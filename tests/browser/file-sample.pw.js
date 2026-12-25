import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const directHTML = new URL("../../project_scheduler.html", import.meta.url).href;
const badge = page => page.getByTestId("save-status");
const read = page => page.evaluate(() => [
  localStorage.getItem("pm_project"), localStorage.getItem("pm_versions"),
].map(value => JSON.parse(value)));
const guard = page => page.evaluate(() => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
});

for (const entry of [directHTML, "/project_scheduler.html"]) {
  test(`a saved plan without a resource list never picks up example people (${entry === directHTML ? "file" : "web"})`, async ({ page }) => {
    await page.addInitScript(() => {
      if (localStorage.getItem("pm_project") !== null) return;
      localStorage.pm_project = JSON.stringify({ projectName: "Legacy project", tasks: [
        { id: "local", name: "Review", parentId: null, order: 0, duration: 1, startDate: "2027-04-02", assigneeId: "former" },
      ] });
      localStorage.pm_versions = JSON.stringify([{ id: "v", name: "Initial", createdAt: 1, tasks: [] }]);
    });
    await page.goto(entry);
    await expect(page.locator('[data-wbs-cell="local:name"]')).toHaveValue("Review");
    await expect(badge(page)).toContainText("Saved in this browser");
    const [plan, versions] = await read(page);
    expect(plan.resources).toEqual([]);
    expect(plan.tasks[0].assigneeId).toBe("former");
    expect(versions).toMatchObject([{ id: "v", name: "Initial" }]);
    await page.getByRole("button", { name: "Export", exact: true }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "Export JSON", exact: true }).click();
    const data = JSON.parse(await readFile(await (await download).path(), "utf8"));
    expect(data.resources).toEqual([]);
    expect(data.tasks).toEqual(plan.tasks);
    expect(data.versions).toEqual(versions);
    await page.reload();
    await expect(badge(page)).toContainText("Saved in this browser");
    expect(await read(page)).toEqual([plan, versions]);
  });
}

for (const action of ["edit", "save version"]) {
  test(`a new direct HTML sample waits for the first ${action} before saving`, async ({ page }, testInfo) => {
    await page.clock.install({ time: new Date("2027-03-02T00:00:00Z") });
    await page.clock.pauseAt(new Date("2027-03-02T00:01:00Z"));
    await page.goto(directHTML);
    await expect(badge(page)).toContainText("Sample plan");
    await page.clock.fastForward(1500);
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    expect(await guard(page)).toBe(false);
    expect(await read(page)).toEqual([null, null]);
    if (action === "edit") {
      await testInfo.attach("direct-file-sample", { body: await page.screenshot(), contentType: "image/png" });
      await page.locator('[data-wbs-cell$=":name"]').first().fill("First explicit edit");
      await expect(badge(page)).toContainText("Unsaved");
      expect(await guard(page)).toBe(true);
    } else {
      await page.getByRole("button", { name: "Save version", exact: true }).click();
      await page.clock.fastForward(1500);
    }
    await expect(badge(page)).toHaveText("Saved in this browser");
    const [project, versions] = await read(page);
    if (action === "edit") {
      expect(project.tasks[0].name).toBe("First explicit edit");
      expect(versions).toEqual([]);
    } else {
      expect(versions).toHaveLength(1);
      expect(versions[0].rawTasks).toEqual(project.tasks);
    }
    expect(await guard(page)).toBe(false);
  });
}

test("an isolated direct HTML tab never saves the sample over a plan it cannot see", async ({ page, context }) => {
  await page.addInitScript(() => {
    localStorage.pm_project = JSON.stringify({
      tasks: [{ id: "a", name: "Stored", parentId: null, order: 0, startDate: "2027-03-01", duration: 1, predecessors: [] }],
      resources: [], sprints: [], levelingOn: false, calendarExceptions: [],
    });
    localStorage.pm_versions = "[]";
  });
  await page.goto(directHTML);
  await expect(badge(page)).toHaveText("Saved in this browser");
  const other = await context.newPage();
  await other.addInitScript(() => {
    // file: tabs may expose different storage. Keep the real change channel.
    const values = new Map();
    window.__writes = [];
    Object.defineProperty(window, "localStorage", { value: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { window.__writes.push(key); values.set(key, value); },
      removeItem: key => values.delete(key),
    } });
  });
  await other.goto(directHTML);
  await expect(badge(other)).toContainText("Sample plan");
  await page.locator('[data-wbs-cell="a:name"]').fill("Edited in the original tab");
  await expect(badge(page)).toHaveText("Saved in this browser");
  await expect(badge(other)).toContainText("Browser data changed elsewhere");
  expect(await other.evaluate(() => window.__writes)).toEqual([]);
  expect((await read(page))[0].tasks[0].name).toBe("Edited in the original tab");
});

test("an empty host-provided store keeps its existing startup behavior for a local HTML", async ({ page }) => {
  await page.addInitScript(() => {
    window.__writes = [];
    window.storage = {
      async get() { return null; },
      async set(key) { window.__writes.push(key); return true; },
    };
  });
  await page.goto(directHTML);
  await expect(badge(page)).toHaveText("Saved in this browser");
  expect(await page.evaluate(() => window.__writes)).toEqual(["pm_project", "pm_versions"]);
  expect(await read(page)).toEqual([null, null]);
});

test("importing a legacy plan into an untouched local sample starts normal saving", async ({ page }) => {
  await page.goto(directHTML);
  await expect(badge(page)).toContainText("Sample plan");
  expect(await read(page)).toEqual([null, null]);
  const plan = {
    schemaVersion: 1, exportedAt: "2027-03-02T00:00:00Z",
    tasks: [{ id: "a", name: "Imported", parentId: null, order: 0, startDate: "2027-03-01", duration: 1, predecessors: [] }],
    resources: [], sprints: [], versions: [], levelingOn: false, calendarExceptions: [],
  };
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
    name: "legacy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await expect(badge(page)).toHaveText("Saved in this browser");
  const [project, versions] = await read(page);
  expect(project.tasks.map(task => task.name)).toEqual(["Imported"]);
  expect(versions).toEqual([]);
});
