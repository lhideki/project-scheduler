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
      removeItem: key => items.delete(key),
    };
    vi.stubGlobal("window", { localStorage });
    const { createProjectStorage } = await import("./storage.js");
    const store = createProjectStorage();
    await store.read();
    return { store, items, set: localStorage.setItem };
  }
  const edit = { project: { tasks: [{ id: "new" }] }, versions: [{ id: "new version" }] };

  it.each([0, 1])("parses the other key even when key %i is malformed and protects both originals", async i => {
    const { store, items, set } = await openStore();
    const key = ["pm_project", "pm_versions"][i];
    items.set(key, "{broken");
    const pair = await store.read();
    expect(pair[i]).toEqual({ status: "failed" });
    expect(pair[1 - i]).toEqual({ status: "loaded", value: i ? { tasks: [] } : [] });
    items.set(key, "newer raw data");
    expect(await store.write(edit)).toBe("conflict");
    expect(set).not.toHaveBeenCalled();
  });

  it("keeps reads, both writes and a quota rollback inside the same exclusive lock", async () => {
    const { store, items, set } = await openStore();
    const before = new Map(items);
    let held;
    const operations = [];
    const request = vi.fn(async (name, run) => {
      held = name;
      try { return await run(); } finally { held = undefined; }
    });
    window.navigator = { locks: { request } };
    window.localStorage.getItem = key => {
      operations.push([held, "read", key]);
      return items.get(key);
    };
    set.mockImplementation((key, value) => {
      operations.push([held, "write", key]);
      if (key === "pm_versions") throw new Error("quota");
      items.set(key, value);
    });
    expect((await store.read())[0].status).toBe("loaded");
    expect(await store.write(edit)).toBe("failed");
    expect(items).toEqual(before);
    expect(request).toHaveBeenCalledTimes(2);
    expect(operations.every(([name]) => name === "project-scheduler:pm_project:pm_versions")).toBe(true);
    expect(operations.filter(([, op]) => op === "write").map(([, , key]) => key))
      .toEqual(["pm_project", "pm_versions", "pm_project"]);
  });

  it("does not bypass a rejected lock and permits a later retry", async () => {
    const { store, set } = await openStore();
    const request = vi.fn().mockRejectedValueOnce(new Error("blocked")).mockRejectedValueOnce(new Error("blocked"))
      .mockImplementation(async (_, run) => run());
    window.navigator = { locks: { request } };
    expect(await store.read()).toEqual([{ status: "failed" }, { status: "failed" }]);
    expect(await store.write(edit)).toBe("failed");
    expect(set).not.toHaveBeenCalled();
    expect(await store.write(edit)).toBe("saved");
  });

  it("ignores a rolled-back change and a stopped watcher while waiting for another tab", async () => {
    const { store, items } = await openStore();
    window.addEventListener = vi.fn();
    window.removeEventListener = vi.fn();
    let release;
    window.navigator = { locks: { request: (_, run) => new Promise(resolve => { release = () => resolve(run()); }) } };
    const onConflict = vi.fn();
    const stop = store.watch(onConflict);
    const notify = window.addEventListener.mock.calls[0][1];
    const event = { storageArea: window.localStorage, key: "pm_project" };
    vi.useFakeTimers();
    try {
      const original = items.get("pm_project");
      items.set("pm_project", "temporary");
      notify(event);
      vi.runAllTimers();
      expect(onConflict).not.toHaveBeenCalled();
      items.set("pm_project", original);
      release();
      await Promise.resolve();
      items.set("pm_project", "permanent");
      notify(event);
      vi.runAllTimers();
      stop();
      release();
      expect(onConflict).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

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

  it("keeps the last saved pair on a quota failure and retries both writes", async () => {
    const { store, items, set } = await openStore();
    const before = new Map(items);
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await store.write(edit)).toBe("failed");
    expect(items).toEqual(before);
    expect(await store.write(edit)).toBe("saved");
    expect(JSON.parse(items.get("pm_project"))).toEqual(edit.project);
    expect(JSON.parse(items.get("pm_versions"))).toEqual(edit.versions);
  });

  it.each([[32, "saved"], [256, "failed"]])("can free room by removing history before a growing plan (%i characters)", async (length, expected) => {
    const { store, items, set } = await openStore();
    const versions = [{ id: "old", name: "x".repeat(128) }];
    items.set("pm_versions", JSON.stringify(versions));
    await store.read();
    const before = new Map(items);
    const capacity = items.get("pm_project").length + items.get("pm_versions").length;
    set.mockImplementation((key, value) => {
      const other = key === "pm_project" ? "pm_versions" : "pm_project";
      if (value.length + items.get(other).length > capacity) throw new Error("quota");
      items.set(key, value);
    });
    const project = { tasks: [], projectName: "y".repeat(length) };
    expect(await store.write({ project, versions })).toBe("failed");
    expect(await store.write({ project, versions: [] })).toBe(expected);
    if (expected === "saved") {
      expect(JSON.parse(items.get("pm_project"))).toEqual(project);
      expect(items.get("pm_versions")).toBe("[]");
    } else {
      expect(items).toEqual(before);
    }
  });

  it.each([null, "{invalid"])("restores the exact previous project (%s) if history cannot be written", async original => {
    const { store, items, set } = await openStore();
    if (original === null) items.delete("pm_project");
    else items.set("pm_project", original);
    await store.read();
    const before = new Map(items);
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await store.write(edit)).toBe("failed");
    expect(items).toEqual(before);
  });

  it.each(["pm_project", "pm_versions"])("does not roll back over a concurrent %s change", async key => {
    const { store, items, set } = await openStore();
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => {
        items.set(key, "external");
        throw new Error("quota");
      });
    expect(await store.write(edit)).toBe("conflict");
    expect(items.get(key)).toBe("external");
    expect(await store.write(edit)).toBe("conflict");
    expect(set).toHaveBeenCalledTimes(2);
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

  it("checks the final saved pair after a storage event burst and still blocks a real change", async () => {
    const { store, items } = await openStore();
    window.addEventListener = vi.fn();
    window.removeEventListener = vi.fn();
    const onConflict = vi.fn();
    const stop = store.watch(onConflict);
    const notify = window.addEventListener.mock.calls[0][1];
    const event = { storageArea: window.localStorage, key: "pm_project" };
    vi.useFakeTimers();
    try {
      const original = items.get("pm_project");
      items.set("pm_project", JSON.stringify(edit.project));
      notify(event);
      items.set("pm_project", original);
      notify(event);
      vi.runAllTimers();
      expect(onConflict).not.toHaveBeenCalled();
      items.set("pm_versions", JSON.stringify(edit.versions));
      notify({ ...event, key: "pm_versions" });
      vi.runAllTimers();
      expect(onConflict).toHaveBeenCalledOnce();
      expect(await store.write(edit)).toBe("conflict");
    } finally {
      stop();
      vi.useRealTimers();
    }
  });

  it("does not send a file change signal when the saved pair was restored", async () => {
    const { store, items, set } = await openStore();
    const channel = { postMessage: vi.fn(), close: vi.fn() };
    useFileChannel(class { constructor() { return channel; } });
    const stop = store.watch(vi.fn());
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("quota"); });
    expect(await store.write(edit)).toBe("failed");
    expect(channel.postMessage).not.toHaveBeenCalled();
    expect(await store.write(edit)).toBe("saved");
    expect(channel.postMessage.mock.calls).toEqual([["changed"]]);
    stop();
  });

  it("still signals a partial file write if restoring the original fails and allows retry", async () => {
    const { store, items, set } = await openStore();
    const channel = { postMessage: vi.fn(), close: vi.fn() };
    useFileChannel(class { constructor() { return channel; } });
    const stop = store.watch(vi.fn());
    expect(await store.write(edit, { edited: false })).toBe("saved");
    expect(await store.write(edit)).toBe("saved");
    expect(channel.postMessage).not.toHaveBeenCalled();
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("quota"); })
      .mockImplementationOnce(() => { throw new Error("rollback blocked"); });
    expect(await store.write({ project: { tasks: [] }, versions: [] })).toBe("failed");
    expect(JSON.parse(items.get("pm_project"))).toEqual({ tasks: [] });
    expect(JSON.parse(items.get("pm_versions"))).toEqual(edit.versions);
    expect(channel.postMessage.mock.calls).toEqual([["changed"]]);
    expect(await store.write({ project: { tasks: [] }, versions: [] })).toBe("saved");
    expect(items.get("pm_versions")).toBe("[]");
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

  function mockReload() {
    const data = new Map();
    const session = {
      getItem: key => data.get(key) ?? null,
      setItem: vi.fn((key, value) => data.set(key, value)),
      removeItem: key => data.delete(key),
    };
    window.sessionStorage = session;
    window.navigation = { currentEntry: { id: "one" } };
    window.performance = { getEntriesByType: () => [{ type: "reload" }] };
    window.navigator = { locks: { request: vi.fn(async (_key, run) => run()) } };
    return session;
  }

  const pending = {
    project: { ...edit.project, projectName: "", resources: [], sprints: [], levelingOn: false, calendarExceptions: [] },
    versions: edit.versions,
  };

  it.each(["pm_project", "pm_versions"])("stages a failed rollback of %s until a complete retry", async first => {
    const { store, items, set } = await openStore();
    const session = mockReload();
    if (first === "pm_versions") {
      items.set(first, JSON.stringify([{ id: "old", name: "x".repeat(200) }]));
      await store.read();
    }
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("second write"); })
      .mockImplementationOnce(() => { throw new Error("rollback"); });
    expect(await store.write(pending)).toBe("failed");
    expect(set.mock.calls.map(([key]) => key)).toEqual([first, first === "pm_project" ? "pm_versions" : "pm_project", first]);
    store.stageReload(pending);
    expect(session.setItem).toHaveBeenCalledOnce();
    const { createProjectStorage } = await import("./storage.js");
    const next = createProjectStorage();
    await next.read();
    expect(next.takeReload()).toEqual(pending);
    expect(next.takeReload()).toBeUndefined();
    expect(await store.write(pending)).toBe("saved");
    store.stageReload(pending);
    expect(session.setItem).toHaveBeenCalledOnce();
  });

  it.each(["held", "pending"])("keeps a new editor away from a %s incomplete save until repair", async state => {
    const { store, items, set } = await openStore();
    const { createProjectStorage } = await import("./storage.js");
    const marker = "project-scheduler:pm_project:pm_versions:incomplete";
    const active = new Set();
    window.navigator = { locks: {
      async request(name, operation) {
        active.add(name);
        try { return await operation(); }
        finally { active.delete(name); }
      },
      async query() {
        const locks = { held: [], pending: [] };
        for (const name of active) locks[state].push({ name });
        return locks;
      },
    } };
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("second write"); })
      .mockImplementationOnce(() => { throw new Error("rollback"); });
    expect(await store.write(pending)).toBe("failed");
    expect(store.incomplete).toBe(true);
    expect([...active]).toEqual([marker]);
    const before = new Map(items);
    const reader = createProjectStorage();
    expect(await reader.read()).toEqual([{ status: "incomplete" }, { status: "incomplete" }]);
    expect(await reader.write(edit)).toBe("conflict");
    expect(items).toEqual(before);
    set.mockImplementationOnce(() => { throw new Error("still unavailable"); });
    expect(await store.write(pending)).toBe("failed");
    expect([...active]).toEqual([marker]);
    expect(await store.write(pending)).toBe("saved");
    expect(store.incomplete).toBe(false);
    expect([...active]).toEqual([]);
    expect(await createProjectStorage().read()).toEqual([
      { status: "loaded", value: pending.project }, { status: "loaded", value: pending.versions },
    ]);
  });

  it("retains the local recovery path if the browser rejects the incomplete save notice", async () => {
    const { store, items, set } = await openStore();
    const session = mockReload();
    window.navigator.locks.query = async () => ({ pending: [], held: [] });
    window.navigator.locks.request.mockImplementation(async (name, operation) => {
      if (name.endsWith(":incomplete")) throw new Error("notice unavailable");
      return operation();
    });
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("second write"); })
      .mockImplementationOnce(() => { throw new Error("rollback"); });
    expect(await store.write(pending)).toBe("failed");
    expect(store.incomplete).toBe(true);
    store.stageReload(pending);
    expect(session.setItem).toHaveBeenCalledOnce();
    expect(await store.write(pending)).toBe("saved");
    expect(store.incomplete).toBe(false);
  });

  it("does not stage a failed write when the original pair was restored", async () => {
    const { store, set, items } = await openStore();
    const session = mockReload();
    const before = new Map(items);
    set.mockImplementationOnce((key, value) => items.set(key, value))
      .mockImplementationOnce(() => { throw new Error("second write"); });
    expect(await store.write(pending)).toBe("failed");
    expect(items).toEqual(before);
    store.stageReload(pending);
    expect(session.setItem).not.toHaveBeenCalled();
  });

  it.each(["unchanged", "winner", "expired", "already saved", "missing field", "mixed format", "quota"])(
    "a download-only reload copy never becomes a retry (%s)", async condition => {
      const { store, items, set } = await openStore();
      const session = mockReload();
      if (condition === "quota") session.setItem.mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
      if (condition === "winner") {
        items.set("pm_versions", '[{"id":"other"}]');
        expect(await store.write(pending)).toBe("conflict");
      }
      store.stageReload(pending, { downloadOnly: true });
      if (condition !== "quota") {
        const note = JSON.parse(session.getItem("pm_reload_pending_v1"));
        // An older app requires previous[]. It must never mistake this copy for permission to save.
        expect(note).not.toHaveProperty("previous");
        expect(note.downloadOnly).toBe(true);
        if (condition === "expired") note.at -= 31000;
        if (condition === "missing field") delete note.edit.versions;
        if (condition === "mixed format") note.previous = [...items.values()];
        session.setItem("pm_reload_pending_v1", JSON.stringify(note));
      }
      if (condition === "already saved") {
        items.set("pm_project", JSON.stringify(pending.project));
        items.set("pm_versions", JSON.stringify(pending.versions));
      }
      const { createProjectStorage } = await import("./storage.js");
      const next = createProjectStorage();
      await next.read();
      const onDownload = vi.fn();
      expect(next.takeReload({ onDownload })).toBeUndefined();
      expect(next.takeReload({ onDownload })).toBeUndefined();
      if (["unchanged", "winner"].includes(condition)) expect(onDownload).toHaveBeenCalledExactlyOnceWith(pending);
      else expect(onDownload).not.toHaveBeenCalled();
      expect(session.getItem("pm_reload_pending_v1")).toBeNull();
      expect(set).not.toHaveBeenCalled();
    }
  );

  it("stages only while waiting, consumes once and still checks for changes at the next write", async () => {
    const { store, set, items } = await openStore();
    const session = mockReload();
    store.stageReload(pending);
    expect(session.setItem).not.toHaveBeenCalled();
    let cancel;
    window.navigator.locks.request.mockImplementationOnce(() => new Promise((_, reject) => { cancel = reject; }));
    const queued = store.write(edit);
    store.stageReload(pending);
    expect(set).not.toHaveBeenCalled();
    cancel(new Error("document discarded"));
    expect(await queued).toBe("failed");
    const { createProjectStorage } = await import("./storage.js");
    const next = createProjectStorage();
    await next.read();
    expect(next.takeReload()).toEqual(pending);
    expect(next.takeReload()).toBeUndefined();
    items.set("pm_versions", '[{"id":"concurrent"}]');
    expect(await next.write(pending)).toBe("conflict");
    expect(set).not.toHaveBeenCalled();
  });

  it.each(["other entry", "navigation", "expired", "future", "invalid", "missing resources", "different plan", "different history", "bad marker", "already saved", "no locks"])(
    "discards a reload retry for %s without touching the saved pair", async condition => {
      const { store, items, set } = await openStore();
      const session = mockReload();
      const note = { at: Date.now(), entry: "one", previous: [...items.values()], edit: structuredClone(pending) };
      if (condition === "other entry") note.entry = "other";
      if (condition === "navigation") window.performance.getEntriesByType = () => [{ type: "navigate" }];
      if (condition === "expired") note.at -= 31000;
      if (condition === "future") note.at += 10000;
      if (condition === "missing resources") delete note.edit.project.resources;
      if (condition === "different plan") note.previous[0] = "{}";
      if (condition === "different history") note.previous[1] = "[1]";
      if (condition === "bad marker") note.previous[0] = 2;
      if (condition === "already saved") {
        items.set("pm_project", JSON.stringify(pending.project));
        items.set("pm_versions", JSON.stringify(pending.versions));
        await store.read();
      }
      if (condition === "no locks") delete window.navigator.locks;
      session.setItem("pm_reload_pending_v1", condition === "invalid" ? "{" : JSON.stringify(note));
      const onConflict = vi.fn();
      expect(store.takeReload({ onConflict })).toBeUndefined();
      if (condition === "different plan" || condition === "different history") {
        expect(onConflict).toHaveBeenCalledExactlyOnceWith(pending);
      } else {
        expect(onConflict).not.toHaveBeenCalled();
      }
      expect(session.getItem("pm_reload_pending_v1")).toBeNull();
      expect(set).not.toHaveBeenCalled();
    }
  );

  it.each(["pm_project", "pm_versions"])("can omit a duplicate %s on quota failure without waiving the raw comparison", async key => {
    const { store, set, items } = await openStore();
    const session = mockReload();
    const unchanged = key === "pm_project" ? pending.project : pending.versions;
    items.set(key, JSON.stringify(unchanged));
    await store.read();
    const { createProjectStorage } = await import("./storage.js");
    for (const winner of [null, "pm_project", "pm_versions"]) {
      const next = createProjectStorage();
      const before = new Map(items);
      window.navigator.locks.request.mockRejectedValueOnce(new Error("unloaded"));
      const queued = store.write(pending);
      session.setItem.mockImplementationOnce(() => { throw new DOMException("quota", "QuotaExceededError"); });
      store.stageReload(pending);
      expect(await queued).toBe("failed");
      const raw = session.getItem("pm_reload_pending_v1");
      expect(raw).not.toBeNull();
      expect(raw.length).toBeLessThan(session.setItem.mock.calls.at(-2)[1].length);
      if (winner) items.set(winner, "different raw value");
      await next.read();
      expect(next.takeReload()).toEqual(winner ? undefined : pending);
      expect(session.getItem("pm_reload_pending_v1")).toBeNull();
      if (winner) items.set(winner, before.get(winner));
    }
    expect(set).not.toHaveBeenCalled();
  });

  it.each(["unchanged", "modified", "superseded", "still full"])("checks the original history when a version was added and the base is %s", async condition => {
    const { store, items, set } = await openStore();
    const session = mockReload();
    const prior = [{ id: "old", name: "Existing snapshot" }];
    items.set("pm_versions", JSON.stringify(prior));
    await store.read();
    const snapshot = { ...pending, versions: [...pending.versions, ...prior] };
    if (condition === "modified") snapshot.versions[1] = { ...prior[0], name: "Renamed" };
    window.navigator.locks.request.mockRejectedValueOnce(new Error("unloaded"));
    const quota = () => { throw new DOMException("quota", "QuotaExceededError"); };
    session.setItem.mockImplementationOnce(quota);
    if (condition === "still full") session.setItem.mockImplementationOnce(quota);
    const queued = store.write(snapshot);
    store.stageReload(snapshot);
    expect(await queued).toBe("failed");
    expect(session.setItem).toHaveBeenCalledTimes(condition === "modified" ? 1 : 2);
    if (condition === "superseded") items.set("pm_versions", JSON.stringify(prior, null, 2));
    const { createProjectStorage } = await import("./storage.js");
    const next = createProjectStorage();
    await next.read();
    const onConflict = vi.fn();
    expect(next.takeReload({ onConflict })).toEqual(condition === "unchanged" ? snapshot : undefined);
    if (condition === "superseded") expect(onConflict).toHaveBeenCalledExactlyOnceWith(snapshot);
    else expect(onConflict).not.toHaveBeenCalled();
    expect(session.getItem("pm_reload_pending_v1")).toBeNull();
    expect(set).not.toHaveBeenCalled();
  });

  it("does not skip changed data to fit a full session store", async () => {
    const { store } = await openStore();
    const session = mockReload();
    window.navigator.locks.request.mockRejectedValueOnce(new Error("unloaded"));
    session.setItem.mockImplementationOnce(() => { throw new DOMException("quota", "QuotaExceededError"); });
    const queued = store.write(pending);
    store.stageReload(pending);
    expect(await queued).toBe("failed");
    expect(session.setItem).toHaveBeenCalledOnce();
    expect(store.takeReload()).toBeUndefined();
  });

  it("a blocked session store does not affect locked writes or turn a failed save into a success", async () => {
    const { store, set } = await openStore();
    const session = mockReload();
    session.setItem.mockImplementation(() => { throw new Error("quota"); });
    window.navigator.locks.request.mockRejectedValueOnce(new Error("blocked"));
    const queued = store.write(pending);
    store.stageReload(pending);
    expect(session.setItem).toHaveBeenCalledOnce();
    expect(await queued).toBe("failed");
    expect(set).not.toHaveBeenCalled();
    Object.defineProperty(window, "sessionStorage", { get: () => { throw new Error("blocked"); } });
    expect(store.takeReload()).toBeUndefined();
    expect(await store.write(pending)).toBe("saved");
  });

  it("keeps an asynchronous host separate from localStorage and its events", async () => {
    const get = vi.fn(async () => null);
    const set = vi.fn(async key => key !== "pm_versions");
    const { createProjectStorage } = await withStorage({ get, set });
    window.navigator = { locks: { request: vi.fn() } };
    const store = createProjectStorage();
    expect(await store.read()).toEqual([{ status: "missing" }, { status: "missing" }]);
    expect(store.watch(vi.fn())).toBeUndefined();
    expect(await store.write(edit)).toBe("failed");
    expect(set.mock.calls.map(([key]) => key)).toEqual(["pm_project", "pm_versions"]);
    expect(window.navigator.locks.request).not.toHaveBeenCalled();
    const sessionAccess = vi.fn();
    Object.defineProperty(window, "sessionStorage", { get: sessionAccess });
    store.stageReload(pending);
    expect(store.takeReload()).toBeUndefined();
    expect(sessionAccess).not.toHaveBeenCalled();
  });
});

describe("a saved local HTML becomes unreadable on reload", () => {
  const reload = { isTrusted: true, activation: { navigationType: "reload" } };
  async function setup(protocol = "file:", host) {
    const { createProjectStorage } = await withStorage(host);
    const data = new Map();
    const session = {
      getItem: key => data.get(key) ?? null,
      setItem: vi.fn((key, raw) => data.set(key, raw)),
      removeItem: key => data.delete(key),
    };
    Object.assign(window, {
      location: { protocol }, sessionStorage: session,
      navigation: { currentEntry: { id: "entry" } },
      performance: { getEntriesByType: () => [{ type: "reload" }] },
    });
    return { store: createProjectStorage(), session, data };
  }

  it("keeps only a one-use hint, independent of the edit retry", async () => {
    const { store, data } = await setup();
    data.set("pm_reload_pending_v1", "an independent retry");
    store.rememberSavedFile(reload);
    const hint = JSON.parse(data.get("pm_saved_file_reload_v1"));
    expect(hint).toEqual({ entry: "entry", at: expect.any(Number) });
    expect(store.takeSavedFileHint()).toBe(true);
    expect(store.takeSavedFileHint()).toBe(false);
    expect([...data]).toEqual([["pm_reload_pending_v1", "an independent retry"]]);
  });

  it.each([
    ["https:", undefined, reload],
    ["file:", {}, reload],
    ["file:", undefined, { ...reload, isTrusted: false }],
    ["file:", undefined, { isTrusted: true, activation: { navigationType: "push" } }],
    ["file:", undefined, { isTrusted: true }],
  ])("does not mark hosts, ordinary pages or unconfirmed departures (%s, %j, %j)", async (protocol, host, event) => {
    const { store, session } = await setup(protocol, host);
    store.rememberSavedFile(event);
    expect(session.setItem).not.toHaveBeenCalled();
  });

  it.each(["old", "future", "other page", "history traversal", "broken"])("discards a %s hint", async reason => {
    const { store, data } = await setup();
    const key = "pm_saved_file_reload_v1";
    store.rememberSavedFile(reload);
    const hint = JSON.parse(data.get(key));
    if (reason === "old") hint.at -= 31000;
    if (reason === "future") hint.at += 5000;
    if (reason === "other page") window.navigation.currentEntry.id = "different";
    if (reason === "history traversal") window.performance.getEntriesByType = () => [{ type: "back_forward" }];
    data.set(key, reason === "broken" ? "{" : JSON.stringify(hint));
    expect(store.takeSavedFileHint()).toBe(false);
    expect(data.has(key)).toBe(false);
  });

  it("also works without a hint when storage or navigation is unavailable", async () => {
    const { store, session } = await setup();
    delete window.navigation;
    store.rememberSavedFile(reload);
    expect(session.setItem).not.toHaveBeenCalled();
    window.navigation = { currentEntry: { id: "entry" } };
    Object.defineProperty(window, "sessionStorage", { get: () => { throw new Error("blocked"); } });
    expect(() => store.rememberSavedFile(reload)).not.toThrow();
    expect(store.takeSavedFileHint()).toBe(false);
  });
});
