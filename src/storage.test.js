import { afterEach, describe, expect, it, vi } from "vitest";

async function withStorage(storage) {
  vi.resetModules();
  vi.stubGlobal("window", { storage });
  return import("./storage.js");
}
afterEach(() => vi.unstubAllGlobals());

describe("storageSet", () => {
  it.each([true, undefined, { key: "pm_project" }])("accepts successful host response %j", async response => {
    const set = vi.fn().mockResolvedValue(response);
    const { storageSet } = await withStorage({ set });
    expect(await storageSet("pm_project", { tasks: [] })).toBe(true);
    expect(set).toHaveBeenCalledWith("pm_project", '{"tasks":[]}', false);
  });
  it("propagates explicit false and rejected host writes", async () => {
    const { storageSet } = await withStorage({ set: vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("quota")) });
    expect(await storageSet("p", {})).toBe(false);
    expect(await storageSet("p", {})).toBe(false);
  });
  it("reports localStorage quota failure through the default adapter", async () => {
    vi.resetModules();
    vi.stubGlobal("window", { localStorage: { setItem: () => { throw new Error("QuotaExceededError"); } } });
    const { storageSet } = await import("./storage.js");
    expect(await storageSet("p", {})).toBe(false);
  });
  it("catches serialization failure without calling the host", async () => {
    const set = vi.fn();
    const { storageSet } = await withStorage({ set });
    const circular = {}; circular.self = circular;
    expect(await storageSet("p", circular)).toBe(false);
    expect(set).not.toHaveBeenCalled();
  });
});

describe("storageRead", () => {
  it("distinguishes missing, unreadable and loaded empty data", async () => {
    const get = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ value: "{bad" })
      .mockRejectedValueOnce(new Error("blocked")).mockResolvedValueOnce({ value: '{"tasks":[]}' });
    const { storageRead } = await withStorage({ get });
    expect(await storageRead("p")).toEqual({ status: "missing" });
    expect(await storageRead("p")).toEqual({ status: "failed" });
    expect(await storageRead("p")).toEqual({ status: "failed" });
    expect(await storageRead("p")).toEqual({ status: "loaded", value: { tasks: [] } });
  });
});

describe("native project storage across tabs", () => {
  async function openStore() {
    vi.resetModules();
    const items = new Map([["pm_project", '{"tasks":[]}'], ["pm_versions", "[]"]]);
    const localStorage = {
      getItem: key => items.get(key) ?? null,
      setItem: vi.fn((key, value) => items.set(key, value)),
    };
    vi.stubGlobal("window", { localStorage });
    const { createProjectStorage } = await import("./storage.js");
    const store = createProjectStorage();
    await store.read();
    return { store, items, set: localStorage.setItem };
  }
  const edit = { project: { tasks: [{ id: "new" }] }, versions: [{ id: "new version" }] };

  it.each(["pm_project", "pm_versions"])("compares %s before writing either key without waiting for a storage event", async key => {
    const { store, items, set } = await openStore();
    items.set(key, "[1]");
    const latest = new Map(items);
    expect(await store.write(edit)).toBe("conflict");
    expect(await store.write(edit)).toBe("conflict");
    expect(items).toEqual(latest);
    expect(set).not.toHaveBeenCalled();
  });

  it("never repopulates another tab's cleared data from a stale snapshot", async () => {
    const { store, items, set } = await openStore();
    items.clear();
    expect(await store.write(edit)).toBe("conflict");
    expect(set).not.toHaveBeenCalled();
  });

  it("allows own successive writes and ignores unrelated preferences", async () => {
    const { store, items, set } = await openStore();
    items.set("pm_ui_locale", '"ja"');
    expect(await store.write(edit)).toBe("saved");
    expect(await store.write(edit)).toBe("saved");
    expect(await store.write({ ...edit, versions: [] })).toBe("saved");
    expect(set.mock.calls.map(([key]) => key)).toEqual(["pm_project", "pm_versions", "pm_versions"]);
    expect(items.get("pm_ui_locale")).toBe('"ja"');
  });

  it("can retry a quota failure without confusing a successful first write with an outside change", async () => {
    const { store, items, set } = await openStore();
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await store.write(edit)).toBe("failed");
    expect(await store.write(edit)).toBe("saved");
    expect(JSON.parse(items.get("pm_project"))).toEqual(edit.project);
    expect(JSON.parse(items.get("pm_versions"))).toEqual(edit.versions);
  });

  it("retains the raw precondition when the original plan is unreadable", async () => {
    const { store, items, set } = await openStore();
    items.set("pm_project", "{invalid");
    expect((await store.read())[0].status).toBe("failed");
    items.set("pm_project", '{"projectName":"Recovered elsewhere"}');
    expect(await store.write(edit)).toBe("conflict");
    expect(set).not.toHaveBeenCalled();
  });

  it("does not overwrite a plan that appears after an inaccessible initial read", async () => {
    vi.resetModules();
    const setItem = vi.fn();
    const getItem = vi.fn().mockImplementationOnce(() => { throw new Error("blocked"); })
      .mockReturnValue('{"projectName":"Newly visible"}');
    vi.stubGlobal("window", { localStorage: { getItem, setItem } });
    const { createProjectStorage } = await import("./storage.js");
    const store = createProjectStorage();
    expect((await store.read())[0].status).toBe("failed");
    expect(await store.write(edit)).toBe("conflict");
    expect(setItem).not.toHaveBeenCalled();
  });

  function useFileChannel(BroadcastChannel) {
    Object.assign(window, {
      location: { protocol: "file:", pathname: "/project_scheduler.html" },
      addEventListener: vi.fn(), removeEventListener: vi.fn(), BroadcastChannel,
    });
  }

  it("sends only a change signal for an actual file edit, including a partial write", async () => {
    const { store, items, set } = await openStore();
    const channel = { postMessage: vi.fn(), close: vi.fn() };
    useFileChannel(class { constructor() { return channel; } });
    const stop = store.watch(vi.fn());
    expect(await store.write(edit, { edited: false })).toBe("saved");
    expect(await store.write(edit)).toBe("saved");
    expect(channel.postMessage).not.toHaveBeenCalled();
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await store.write({ project: { tasks: [] }, versions: [] })).toBe("failed");
    expect(JSON.parse(items.get("pm_project"))).toEqual({ tasks: [] });
    expect(JSON.parse(items.get("pm_versions"))).toEqual(edit.versions);
    expect(channel.postMessage.mock.calls).toEqual([["changed"]]);
    stop();
    expect(channel.close).toHaveBeenCalledOnce();
  });

  it("blocks already queued writes even when file storage still shows the old values", async () => {
    const { store, set } = await openStore();
    const channel = { close: vi.fn() };
    useFileChannel(class { constructor() { return channel; } });
    const onConflict = vi.fn();
    const stop = store.watch(onConflict);
    channel.onmessage({ data: "unknown" });
    expect(onConflict).not.toHaveBeenCalled();
    channel.onmessage({ data: "changed" });
    expect(onConflict).toHaveBeenCalledOnce();
    expect(await store.write(edit)).toBe("conflict");
    expect(set).not.toHaveBeenCalled();
    stop();
  });

  it("keeps a successful local save when a file notice cannot be posted", async () => {
    const { store, items } = await openStore();
    useFileChannel(class {
      postMessage() { throw new Error("blocked"); }
      close() {}
    });
    const stop = store.watch(vi.fn());
    expect(await store.write(edit)).toBe("saved");
    expect(JSON.parse(items.get("pm_versions"))).toEqual(edit.versions);
    stop();
  });

  it("keeps checking localStorage when file channels are unavailable", async () => {
    const { store, items } = await openStore();
    useFileChannel(class { constructor() { throw new Error("blocked"); } });
    const stop = store.watch(vi.fn());
    expect(await store.write(edit)).toBe("saved");
    items.set("pm_versions", "[]");
    expect(await store.write(edit)).toBe("conflict");
    stop();
  });

  it("keeps an asynchronous host separate from localStorage and its events", async () => {
    const get = vi.fn(async () => null);
    const set = vi.fn(async key => key !== "pm_versions");
    const { createProjectStorage } = await withStorage({ get, set });
    const store = createProjectStorage();
    expect(await store.read()).toEqual([{ status: "missing" }, { status: "missing" }]);
    expect(store.watch(vi.fn())).toBeUndefined();
    expect(await store.write(edit)).toBe("failed");
    expect(set.mock.calls.map(([key]) => key)).toEqual(["pm_project", "pm_versions"]);
  });
});
