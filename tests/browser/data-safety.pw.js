import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const browserErrors = new WeakMap();
test.beforeEach(async ({ page }) => {
  const errors = [];
  browserErrors.set(page, errors);
  page.on("pageerror", error => errors.push(error.message));
});
test.afterEach(async ({ page }) => {
  expect(browserErrors.get(page), "No uncaught browser errors").toEqual([]);
});

const fixture = () => ({
  schemaVersion: 1,
  exportedAt: "2026-10-06T12:00:00.000Z",
  tasks: [
    { id: "design", name: "Design", parentId: null, order: 0, startDate: "2026-10-01", duration: 2, assigneeId: "r1", sprintIds: ["s1"], predecessors: [] },
    { id: "build", name: "Build", parentId: null, order: 1, startDate: "2026-10-05", duration: 3, assigneeId: "r1", sprintIds: ["s1"], predecessors: [{ id: "design", type: "FS", lag: 0 }] },
  ],
  resources: [{ id: "r1", name: "Test engineer", weeklyCapacity: 5, monthlyCapacity: 20 }],
  sprints: [{ id: "s1", name: "October sprint", startDate: "2026-10-01", endDate: "2026-10-30", order: 0 }],
  versions: [{ id: "v-local", name: "Existing baseline", createdAt: 1, tasks: [], hasWbsInfo: false, hasFullSnapshot: false }],
  levelingOn: true,
  calendarExceptions: [{ date: "2026-10-07", type: "holiday", name: "Test holiday" }],
});

async function boot(page, project = fixture(), options = {}) {
  await page.addInitScript(({ project, options }) => {
    if (!localStorage.getItem("qa-fixture-installed")) {
      const { versions, ...plan } = project;
      localStorage.setItem("pm_project", options.corrupt ? "{broken" : JSON.stringify(plan));
      localStorage.setItem("pm_versions", JSON.stringify(versions));
      localStorage.setItem("qa-fixture-installed", "true");
    }
    window.__saveMode = options.mode || "success";
    window.__writes = [];
    window.__pendingWrites = [];
    window.storage = {
      async get(key) { const value = localStorage.getItem(key); return value === null ? null : { value }; },
      async set(key, value) {
        if (key === "pm_ui_locale") { localStorage.setItem(key, value); return true; }
        window.__writes.push({ key, value });
        if (window.__saveMode === "false") return false;
        if (window.__saveMode === "throw") throw new Error("QuotaExceededError: simulated test storage failure");
        if (window.__saveMode === "defer") await new Promise(resolve => window.__pendingWrites.push(resolve));
        localStorage.setItem(key, value);
        return true;
      },
    };
    if (options.linked) window.showOpenFilePicker = undefined;
  }, { project, options });
  await page.goto(options.linked ? "/project_scheduler.html?schedule=qa-synthetic" : "/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toBeVisible();
}
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const readStored = page => page.evaluate(() => ({ project: JSON.parse(localStorage.getItem("pm_project")), versions: JSON.parse(localStorage.getItem("pm_versions")) }));
const stripped = ({ exportedAt, schemaVersion, ...project }) => project;
async function upload(page, data, input = 'input[type="file"][aria-label="Import"]') {
  await page.locator(input).setInputFiles({ name: "qa-project.json", mimeType: "application/json", buffer: Buffer.from(typeof data === "string" ? data : JSON.stringify(data)) });
}
async function exportJSON(page, backup = false) {
  const download = page.waitForEvent("download");
  if (backup) await page.getByRole("button", { name: "Back up as JSON", exact: true }).click();
  else {
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export JSON", exact: true }).click();
  }
  return JSON.parse(await readFile(await (await download).path(), "utf8"));
}
async function screenshot(page, testInfo, name) {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: "image/png" });
}

const leaveBlocked = page => page.evaluate(() => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
});

test("startup alone never forces a write or warning, but the first edit is guarded immediately", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-10-05T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-10-05T12:01:00Z"));
  await boot(page);
  await expect(page.getByTestId("save-status")).toContainText("Unsaved");
  expect(await leaveBlocked(page)).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  expect(await page.evaluate(() => window.__writes)).toEqual([]);
  await page.locator('[data-wbs-cell="design:name"]').fill("First edit");
  expect(await leaveBlocked(page)).toBe(true);
  await saved(page);
  expect((await readStored(page)).project.tasks[0].name).toBe("First edit");
});

test("a previous export timer cannot dismiss a new PNG alert", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-10-05T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-10-05T12:01:00Z"));
  await boot(page);
  await exportJSON(page);
  await expect(page.getByText("Exported the project to a JSON file", { exact: true })).toBeVisible();
  await page.clock.fastForward(2500);
  await page.setViewportSize({ width: 768, height: 800 });
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Copy as PNG (visible area)" }).click();
  const warning = page.getByRole("alert").filter({ hasText: "divider to the left" });
  await expect(warning).toBeInViewport();
  await page.clock.fastForward(200); // Cross the original notification's timeout.
  await expect(warning).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(warning).toBeHidden();
});

test("immediate reload preserves a pending task edit and a newly saved version in native storage", async ({ page }) => {
  await page.addInitScript(data => {
    if (localStorage.getItem("pm_project") !== null) return;
    const { versions, ...project } = data;
    localStorage.setItem("pm_project", JSON.stringify(project));
    localStorage.setItem("pm_versions", JSON.stringify(versions));
  }, fixture());
  page.on("dialog", dialog => dialog.accept());
  await page.goto("/project_scheduler.html");
  await saved(page);
  expect(await leaveBlocked(page)).toBe(false);
  await page.locator('[data-wbs-cell="design:name"]').fill("Just edited");
  await expect(page.getByTestId("save-status")).toContainText("Unsaved");
  await page.reload();
  await saved(page);
  await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue("Just edited");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(page.getByTestId("save-status")).toContainText("Unsaved");
  await page.reload();
  await saved(page);
  const restored = await readStored(page);
  expect(restored.versions).toHaveLength(2);
  expect(restored.versions[0].rawTasks[0].name).toBe("Just edited");
  expect(restored.versions[1].name).toBe("Existing baseline");
  expect(await leaveBlocked(page)).toBe(false);
});

test("hiding a page flushes immediately and protects pending host writes without duplicates", async ({ page }) => {
  await boot(page);
  await saved(page);
  await page.evaluate(() => { window.__saveMode = "defer"; window.__writes = []; });
  await page.locator('input[value="Design"]').fill("Background edit");
  await expect(page.getByTestId("save-status")).toContainText("Unsaved");
  const count = await page.evaluate(async () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.visibilityState;
    await Promise.resolve();
    return window.__pendingWrites.length;
  });
  expect(count).toBe(2);
  expect(await leaveBlocked(page)).toBe(true);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    window.__pendingWrites.splice(0).forEach(resolve => resolve());
  });
  await saved(page);
  expect(await leaveBlocked(page)).toBe(false);
  expect(await page.evaluate(() => window.__writes.map(write => write.key))).toEqual(["pm_project", "pm_versions"]);
  expect((await readStored(page)).project.tasks[0].name).toBe("Background edit");
});

test("latest edit is pending until both serialized writes finish", async ({ page }, testInfo) => {
  await boot(page); await saved(page);
  await page.evaluate(() => { window.__saveMode = "defer"; });
  await page.locator('input[value="Design"]').fill("Design first edit");
  await expect.poll(() => page.evaluate(() => window.__pendingWrites.length)).toBe(2);
  await page.locator('input[value="Design first edit"]').fill("Design latest edit");
  await expect(page.getByTestId("save-status")).toContainText("Unsaved");
  await page.evaluate(() => window.__pendingWrites.splice(0).forEach(resolve => resolve()));
  await expect(page.getByTestId("save-status")).toContainText("Unsaved");
  await expect.poll(() => page.evaluate(() => window.__pendingWrites.length)).toBe(2);
  await page.evaluate(() => { window.__saveMode = "success"; window.__pendingWrites.splice(0).forEach(resolve => resolve()); });
  await saved(page);
  expect((await readStored(page)).project.tasks[0].name).toBe("Design latest edit");
  await screenshot(page, testInfo, "01-saved-latest-plan.png");
});

for (const mode of ["false", "throw"]) {
  test(`storage ${mode} retains edits and version, backs up JSON, and retries`, async ({ page }, testInfo) => {
    await boot(page); await saved(page);
    await page.evaluate(mode => { window.__saveMode = mode; }, mode);
    await page.locator('input[value="Design"]').fill("Unsaved design change");
    await expect(page.getByTestId("save-status")).toHaveText("Could not save");
    expect(await leaveBlocked(page)).toBe(true);
    await page.getByRole("button", { name: /^Versions/ }).click();
    await page.getByRole("textbox", { name: "Version name", exact: true }).fill("Emergency snapshot");
    await page.getByRole("button", { name: "Save current schedule", exact: true }).click();
    await expect(page.getByText('Added version "Emergency snapshot" on this screen. Browser save is pending.')).toBeVisible();
    await expect(page.getByTestId("save-status")).toHaveText("Could not save");
    expect((await readStored(page)).versions).toHaveLength(1);
    if (mode === "false") await screenshot(page, testInfo, "02-save-failure-and-json-backup.png");
    const backup = await exportJSON(page, true);
    expect(backup.tasks[0].name).toBe("Unsaved design change");
    expect(backup.versions[0].name).toBe("Emergency snapshot");
    await page.evaluate(() => { window.__saveMode = "success"; });
    await page.getByRole("button", { name: "Retry saving", exact: true }).click();
    await saved(page);
    expect((await readStored(page)).versions).toHaveLength(2);
    await page.reload(); await saved(page);
    expect((await exportJSON(page)).tasks[0].name).toBe("Unsaved design change");
  });
}

test("invalid JSON and cancelled imports leave all plan fields and history intact", async ({ page }, testInfo) => {
  await boot(page); await saved(page);
  await page.locator('input[value="Design"]').fill("Edited original"); await saved(page);
  const before = stripped(await exportJSON(page));
  for (const malformed of [
    { ...fixture(), tasks: [null] },
    { ...fixture(), tasks: [{ ...fixture().tasks[0], startDate: "2026-02-30" }] },
    { ...fixture(), versions: [{ ...fixture().versions[0], tasks: [null] }] },
  ]) {
    await upload(page, malformed);
    await expect(page.getByRole("alert")).toContainText("The project data is invalid");
    expect(stripped(await exportJSON(page))).toEqual(before);
  }
  await upload(page, { ...fixture(), tasks: [null] });
  await expect(page.getByRole("alert")).toContainText("tasks[0]");
  await screenshot(page, testInfo, "03-invalid-json-plan-preserved.png");
  await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
  await expect(page.getByRole("alert")).toContainText("プロジェクトの内容に不正な項目があります");
  await screenshot(page, testInfo, "04-invalid-json-japanese.png");
  await page.getByRole("combobox", { name: "表示言語" }).selectOption("en");
  await upload(page, "{broken");
  await expect(page.getByRole("alert")).toContainText("The file is not valid JSON");
  expect(stripped(await exportJSON(page))).toEqual(before);
  await upload(page, { ...fixture(), tasks: [] });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(stripped(await exportJSON(page))).toEqual(before);
  // Failed/cancelled imports did not reset task undo history.
  await page.locator('input[value="Edited original"]').blur();
  await page.keyboard.press("Control+z");
  await expect(page.locator('input[value="Design"]')).toBeVisible();
});

test("a valid empty import merges versions and restores every setting after reload", async ({ page }, testInfo) => {
  await boot(page); await saved(page);
  const empty = { ...fixture(), tasks: [], resources: [{ id: "empty-resource", name: "Retained resource", weeklyCapacity: 4, monthlyCapacity: 16 }], versions: [{ id: "v-new", name: "Imported baseline", createdAt: 2, tasks: [] }], levelingOn: false };
  await upload(page, empty);
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await saved(page);
  await page.reload(); await saved(page);
  const restored = await exportJSON(page);
  expect(restored.tasks).toEqual([]);
  expect(restored.resources).toEqual(empty.resources);
  expect(restored.sprints).toEqual(empty.sprints);
  expect(restored.calendarExceptions).toEqual(empty.calendarExceptions);
  expect(restored.levelingOn).toBe(false);
  expect(restored.versions.map(version => version.id)).toEqual(["v-new", "v-local"]);
  await screenshot(page, testInfo, "05-empty-project-restored.png");
});

test("missing plan keeps the saved versions available for recovery without saving the sample", async ({ page }, testInfo) => {
  const { tasks, resources, sprints, calendarExceptions, levelingOn, versions } = fixture();
  const history = JSON.stringify([{ ...versions[0], rawTasks: tasks, rawResources: resources,
    rawSprints: sprints, rawCalendarExceptions: calendarExceptions, rawLevelingOn: levelingOn }]);
  await page.addInitScript(raw => {
    if (!localStorage.getItem("pm_versions")) localStorage.setItem("pm_versions", raw);
  }, history);
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  await expect(page.getByRole("alert")).toContainText("Only the version history");
  expect(await leaveBlocked(page)).toBe(false);
  const backup = await exportJSON(page, true);
  expect(backup.tasks).toEqual([]);
  expect(backup.resources).toEqual([]);
  expect(backup.versions[0].rawTasks).toEqual(tasks);
  await page.getByRole("button", { name: /^Versions/ }).click();
  await screenshot(page, testInfo, "recover-history.png");
  await page.getByRole("button", { name: /^Restore this version/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  expect(await leaveBlocked(page)).toBe(true);
  expect(await exportJSON(page, true)).toMatchObject({ tasks, resources, sprints, calendarExceptions, levelingOn });
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  const retry = page.getByRole("button", { name: "Retry saving", exact: true });
  await retry.click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => [localStorage.getItem("pm_project"), localStorage.getItem("pm_versions")])).toEqual([null, history]);
  await retry.click();
  await dialog.getByRole("button", { name: "Retry saving", exact: true }).click();
  await saved(page);
  await expect(page.getByRole("alert", { name: "Saved data could not be restored" })).toHaveCount(0);
  await page.reload();
  await saved(page);
  expect((await readStored(page)).project).toMatchObject({ tasks, resources, sprints, calendarExceptions, levelingOn });
});

test("corrupt history keeps the plan available for backup and respects a newer save on retry", async ({ page }, testInfo) => {
  const { versions, ...plan } = fixture();
  await page.addInitScript(project => {
    localStorage.setItem("pm_project", JSON.stringify(project));
    localStorage.setItem("pm_versions", "{broken");
  }, plan);
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  await expect(page.getByRole("alert")).toContainText("Only the current plan");
  expect(await exportJSON(page, true)).toMatchObject({ ...stripped(plan), versions: [] });
  await screenshot(page, testInfo, "recover-plan.png");
  expect(await page.evaluate(() => localStorage.getItem("pm_versions"))).toBe("{broken");
  await page.getByRole("button", { name: "Retry saving", exact: true }).click();
  await page.evaluate(value => localStorage.setItem("pm_versions", JSON.stringify(value)), versions);
  await page.getByRole("dialog").getByRole("button", { name: "Retry saving", exact: true }).click();
  await expect(page.getByTestId("save-status")).toContainText("changed elsewhere");
  expect(await readStored(page)).toEqual({ project: plan, versions });
});

test("unreadable stored data is preserved until an explicit retry confirmation", async ({ page }) => {
  await boot(page, fixture(), { corrupt: true });
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  expect(await leaveBlocked(page)).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.waitForTimeout(1000); // prove no debounced write replaced the unreadable data
  expect(await page.evaluate(() => localStorage.getItem("pm_project"))).toBe("{broken");
  await page.getByRole("button", { name: "Retry saving", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem("pm_project"))).toBe("{broken");
  await page.getByRole("button", { name: "Retry saving", exact: true }).click();
  await page.getByRole("button", { name: "Retry saving", exact: true }).last().click();
  await saved(page);
});

test("edits after a failed restore warn on exit without replacing unreadable storage", async ({ page }) => {
  await boot(page, fixture(), { corrupt: true });
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  expect(await leaveBlocked(page)).toBe(false);
  await upload(page, fixture());
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await page.locator('[data-wbs-cell="design:name"]').fill("Recovered edit");
  expect(await leaveBlocked(page)).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  const retry = page.getByRole("button", { name: "Retry saving", exact: true });
  await retry.click();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(await leaveBlocked(page)).toBe(true);
  const backup = await exportJSON(page, true);
  expect(backup.tasks[0].name).toBe("Recovered edit");
  expect(await page.evaluate(() => window.__writes)).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("pm_project"))).toBe("{broken");
  await retry.click();
  await dialog.getByRole("button", { name: "Retry saving", exact: true }).click();
  await saved(page);
  expect(await leaveBlocked(page)).toBe(false);
  expect((await readStored(page)).project.tasks[0].name).toBe("Recovered edit");
});

test("linked JSON validates before replacement and never writes the local plan", async ({ page }) => {
  await boot(page, fixture(), { linked: true });
  await expect(page.getByTestId("save-status")).toContainText("Automatic saving is off");
  const before = await readStored(page);
  await upload(page, fixture(), 'input[aria-label="Linked JSON file"]');
  await expect(page.locator('input[value="Design"]')).toBeVisible();
  await page.locator('input[value="Design"]').fill("Linked screen edit");
  expect(await leaveBlocked(page)).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await upload(page, { ...fixture(), tasks: [null] }, 'input[aria-label="Linked JSON file"]');
  await expect(page.getByRole("alert")).toContainText("tasks[0]");
  await expect(page.locator('input[value="Linked screen edit"]')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await readStored(page)).toEqual(before);
  expect(await page.evaluate(() => window.__writes)).toEqual([]);
});

test("a linked file read failure keeps the edit and lets the user select the same file again", async ({ page }) => {
  await boot(page, fixture(), { linked: true });
  const before = await readStored(page);
  const select = async (button, name, project) => {
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: button, exact: true }).click();
    await (await chooser).setFiles({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(project)) });
  };
  await select("Select JSON", "first.json", fixture());
  const task = page.locator('[data-wbs-cell="design:name"]');
  await task.fill("Keep this edit");
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      File.prototype.text = read;
      throw new DOMException("Simulated offline file", "NotReadableError");
    };
  });
  const replacement = { ...fixture(), projectName: "Reconnected" };
  const fileName = "a".repeat(160) + "other.json";
  await select("Select another JSON", fileName, replacement);
  await expect(page.getByText("Could not load the linked JSON: The linked file could not be read")).toBeVisible();
  await expect(task).toHaveValue("Keep this edit");
  await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
  await expect(page.getByText("連携JSONを読み込めませんでした: 関連付けたファイルを読み込めません")).toBeVisible();
  await page.setViewportSize({ width: 320, height: 630 });
  await select("JSONを選び直す", fileName, replacement);
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(fileName);
  expect(await dialog.locator("#confirmation-message").evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(task).toHaveValue("Keep this edit");
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(task).toHaveValue("Keep this edit");
  await select("JSONを選び直す", fileName, replacement);
  await dialog.getByRole("button", { name: "切り替える", exact: true }).click();
  await expect(page.getByTestId("project-name")).toHaveText("Reconnected");
  await expect(task).toHaveValue("Design");
  expect(await readStored(page)).toEqual(before);
  expect(await page.evaluate(() => window.__writes)).toEqual([]);
});

test("embedded HTML validates data and remains isolated from local storage", async ({ page }) => {
  const html = await readFile("project_scheduler.html", "utf8");
  const embedded = project => html.replace("</head>", `<script id="project-scheduler-embedded" type="application/json">${JSON.stringify(project).replace(/</g, "\\u003c")}</script></head>`);
  await page.route("**/shared-qa.html", route => route.fulfill({ contentType: "text/html", body: embedded(fixture()) }));
  await page.goto("/shared-qa.html");
  await expect(page.getByTestId("save-status")).toContainText("Automatic saving is off");
  await page.locator('input[value="Design"]').fill("Embedded edit");
  expect(await leaveBlocked(page)).toBe(false);
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => localStorage.getItem("pm_project"))).toBeNull();
  expect((await exportJSON(page)).tasks[0].name).toBe("Embedded edit");
  await page.reload();
  await expect(page.locator('input[value="Design"]')).toBeVisible();
  await page.unroute("**/shared-qa.html");
  await page.route("**/shared-qa.html", route => route.fulfill({ contentType: "text/html", body: embedded({ ...fixture(), tasks: [null] }) }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("tasks[0]");
  expect(await page.locator('input[value="Design"]').count()).toBe(0);
});

test("a delayed initial storage read never exposes editable placeholder data", async ({ page }) => {
  await page.addInitScript(project => {
    window.__resolveProjectRead = null;
    window.storage = {
      async get(key) {
        if (key === "pm_project") return await new Promise(resolve => { window.__resolveProjectRead = () => resolve({ value: JSON.stringify(project) }); });
        if (key === "pm_versions") return { value: "[]" };
        return null;
      },
      async set() { return true; },
    };
  }, fixture());
  await page.goto("/project_scheduler.html");
  await expect(page.getByRole("status")).toHaveText("Loading saved project…");
  await expect(page.getByRole("button", { name: "Import", exact: true })).toHaveCount(0);
  await expect(page.locator('input')).toHaveCount(0);
  await page.evaluate(() => window.__resolveProjectRead());
  await saved(page);
  await expect(page.locator('input[value="Design"]')).toBeVisible();
});

for (const start of ["", "2026-11-02"]) {
  test(`UI-editable sprint date '${start}' and capacity survive save and reload with a version`, async ({ page }) => {
    await boot(page); await saved(page);
    await page.getByRole("button", { name: /^Sprints/ }).click();
    await page.locator('input[type="date"]').first().fill(start);
    await page.getByRole("button", { name: "Resources", exact: true }).click();
    await page.locator('input[type="number"]').first().fill("-1");
    await page.getByRole("button", { name: /^Versions/ }).click();
    await page.getByRole("textbox", { name: "Version name", exact: true }).fill("Editing snapshot");
    await page.getByRole("button", { name: "Save current schedule", exact: true }).click();
    await saved(page);
    const before = stripped(await exportJSON(page));
    expect(before.sprints[0].startDate).toBe(start);
    expect(before.resources[0].weeklyCapacity).toBe(-1);
    expect(before.versions[0].rawSprints[0].startDate).toBe(start);
    await page.reload(); await saved(page);
    expect(stripped(await exportJSON(page))).toEqual(before);
  });
}

test("a cleared calendar date survives save and reload with its raw version snapshot", async ({ page }, testInfo) => {
  await boot(page); await saved(page);
  await page.getByRole("button", { name: /^Calendar/ }).click();
  await page.locator('input[type="date"]').fill("");
  await page.getByRole("button", { name: /^Versions/ }).click();
  await page.getByRole("textbox", { name: "Version name", exact: true }).fill("Calendar editing snapshot");
  await page.getByRole("button", { name: "Save current schedule", exact: true }).click();
  await saved(page);
  const before = stripped(await exportJSON(page));
  expect(before.calendarExceptions).toEqual([{ date: "", type: "holiday", name: "Test holiday" }]);
  expect(before.versions[0].rawCalendarExceptions).toEqual(before.calendarExceptions);
  await page.reload(); await saved(page);
  expect(stripped(await exportJSON(page))).toEqual(before);
  await page.getByRole("button", { name: /^Calendar/ }).click();
  await expect(page.locator('input[type="date"]')).toHaveValue("");
  await screenshot(page, testInfo, "06-cleared-calendar-date-restored.png");
  await page.locator('input[type="date"]').fill("2026-10-08");
  await saved(page);
  expect((await readStored(page)).project.calendarExceptions[0].date).toBe("2026-10-08");
});

test("incomplete calendar edits remain in the JSON backup and stop a broken HTML export", async ({ page }) => {
  await boot(page);
  await saved(page);
  await page.getByRole("button", { name: /^Calendar/ }).click();
  const date = page.locator('input[type="date"]');
  await date.fill("");
  await saved(page);
  const json = await exportJSON(page);
  expect(json.calendarExceptions[0].date).toBe("");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("This JSON backup needs corrections before import");
  await expect(alert).toContainText("calendarExceptions[0].date");
  await expect(alert.getByRole("button", { name: /without version history/ })).toHaveCount(0);
  const downloads = [];
  page.on("download", file => downloads.push(file.suggestedFilename()));
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export shareable HTML" }).click();
  await expect(alert).toContainText("Could not create a shareable HTML file");
  await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
  await expect(alert).toContainText("共有用HTMLを作成できません");
  await date.fill("2026-10-08");
  await expect(page.getByTestId("save-status")).toHaveText("このブラウザに保存済み");
  await expect(alert).toHaveCount(0);
  expect(downloads).toEqual([]);
});

test("a draft in version history offers an explicit, reopenable current plan without changing the backup", async ({ page, context }) => {
  await boot(page);
  await saved(page);
  await page.getByRole("button", { name: /^Calendar/ }).click();
  await page.locator('input[type="date"]').fill("");
  await page.getByRole("button", { name: /^Versions/ }).click();
  await page.getByRole("textbox", { name: "Version name", exact: true }).fill("Draft");
  await page.getByRole("button", { name: "Save current schedule", exact: true }).click();
  await page.getByRole("button", { name: /^Calendar/ }).click();
  await page.locator('input[type="date"]').fill("2026-10-08");
  await saved(page);
  const before = await readStored(page);
  const backup = await exportJSON(page);
  expect(backup.versions).toHaveLength(2);
  expect(backup.versions[0].rawCalendarExceptions[0].date).toBe("");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("versions[0].rawCalendarExceptions[0].date");
  async function currentOnly(format) {
    const event = page.waitForEvent("download");
    await alert.getByRole("button", { name: "Export " + format + " without version history" }).click();
    const file = await event;
    expect(file.suggestedFilename()).toContain("-current_");
    return readFile(await file.path(), "utf8");
  }
  const current = JSON.parse(await currentOnly("JSON"));
  expect(stripped(current)).toEqual({ ...stripped(backup), versions: [] });
  await upload(page, current);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export shareable HTML" }).click();
  const html = await currentOnly("HTML");
  const viewer = await context.newPage();
  await viewer.route("**/current-only.html", route => route.fulfill({ contentType: "text/html", body: html }));
  await viewer.goto("/current-only.html");
  await expect(viewer.locator('[data-wbs-cell="design:name"]')).toHaveValue("Design");
  await expect(viewer.getByRole("alert")).toHaveCount(0);
  await viewer.close();
  expect(await readStored(page)).toEqual(before);
  expect(stripped(await exportJSON(page))).toEqual(stripped(backup));
});

async function openLocalTabs(page, context) {
  await page.addInitScript(data => {
    if (localStorage.getItem("pm_project") !== null) return;
    const { versions, ...project } = data;
    localStorage.setItem("pm_project", JSON.stringify(project));
    localStorage.setItem("pm_versions", JSON.stringify(versions));
  }, fixture());
  await page.goto("/project_scheduler.html");
  await saved(page);
  const other = await context.newPage();
  other.on("pageerror", error => browserErrors.get(page).push(error.message));
  await other.goto("/project_scheduler.html");
  await saved(other);
  return other;
}

test("reloading a queued edit with a large history keeps the new and previous snapshots", async ({ page, context }, testInfo) => {
  const seed = await page.addInitScript(data => {
    const { versions, ...project } = data;
    const history = Array.from({ length: 48 }, (_, i) => ({
      ...versions[0], id: "v" + i, createdAt: 100 + i, hasFullSnapshot: true,
      rawTasks: [{ ...project.tasks[0], notes: "x".repeat(65536) }],
      rawResources: project.resources, rawSprints: project.sprints,
    }));
    localStorage.pm_project = JSON.stringify(project);
    localStorage.pm_versions = JSON.stringify(history);
  }, fixture());
  await page.goto("/project_scheduler.html");
  // Never recreate the fixture during reload, even if storage is empty.
  await seed.dispose();
  await saved(page);
  const other = await context.newPage();
  await other.goto("/project_scheduler.html");
  await saved(other);
  const history = (skip = 0) => page.evaluate(skip => {
    const versions = JSON.parse(localStorage.pm_versions);
    return [versions.length, versions.slice(skip).every((v, i) => v.id === "v" + i && v.rawTasks[0].notes === "x".repeat(65536))];
  }, skip);
  expect(await history()).toEqual([48, true]);
  page.on("dialog", dialog => dialog.accept());
  await other.evaluate(() => new Promise((ready, reject) => {
    navigator.locks.request("project-scheduler:pm_project:pm_versions", () => new Promise(release => {
      window.__releaseSave = release;
      ready();
    })).catch(reject);
  }));
  try {
    await page.bringToFront();
    await page.locator('[data-wbs-cell="design:name"]').fill("Keep this edit");
    await page.getByRole("button", { name: "Save version", exact: true }).click();
    await expect(page.getByTestId("save-status")).toContainText("Unsaved");
    await page.reload({ waitUntil: "commit" });
  } finally {
    await other.evaluate(() => window.__releaseSave());
  }
  await saved(page);
  await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue("Keep this edit");
  expect(await history(1)).toEqual([49, true]);
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_versions)[0].rawTasks[0].name)).toBe("Keep this edit");
  expect(await page.evaluate(() => sessionStorage.getItem("pm_reload_pending_v1"))).toBeNull();
  const fresh = await context.newPage();
  await fresh.goto("/project_scheduler.html");
  await saved(fresh);
  await expect(fresh.locator('[data-wbs-cell="design:name"]')).toHaveValue("Keep this edit");
  expect(await fresh.evaluate(() => JSON.parse(localStorage.pm_versions).length)).toBe(49);
  await screenshot(page, testInfo, "queued-edit-large-history.png");
});

test("leaving the document during a queued save does not stage a reload copy", async ({ page, context }) => {
  const other = await openLocalTabs(page, context);
  page.on("dialog", dialog => dialog.accept());
  await page.addInitScript(() => {
    window.__hadRetry = !!sessionStorage.getItem("pm_reload_pending_v1");
  });
  await other.evaluate(() => new Promise((ready, reject) => {
    navigator.locks.request("project-scheduler:pm_project:pm_versions", () => new Promise(release => {
      window.__releaseSave = release;
      ready();
    })).catch(reject);
  }));
  try {
    await page.locator('[data-wbs-cell="design:name"]').fill("Leaving");
    await expect(page.getByTestId("save-status")).toContainText("Unsaved");
    await page.goto("/project_scheduler.html?other", { waitUntil: "domcontentloaded" });
    expect(await page.evaluate(() => window.__hadRetry)).toBe(false);
  } finally {
    await other.evaluate(() => window.__releaseSave());
  }
});

for (const winner of ["pending edit", "other plan", "other history"]) {
  test(`reload while waiting for the save lock preserves the ${winner}`, async ({ page, context }, testInfo) => {
    const other = await openLocalTabs(page, context);
    const before = await readStored(page);
    const name = "project-scheduler:pm_project:pm_versions";
    page.on("dialog", dialog => dialog.accept());
    await other.evaluate(lock => new Promise((ready, reject) => {
      navigator.locks.request(lock, () => new Promise(release => {
        window.__releaseSave = release;
        ready();
      })).catch(reject);
    }), name);
    try {
      // Queue a real competing write ahead of this tab's beforeunload save.
      if (winner !== "pending edit") {
        if (winner === "other history") {
          await other.getByRole("button", { name: "Save version", exact: true }).click();
        } else {
          await other.locator('[data-wbs-cell="design:name"]').fill("Other plan");
        }
        expect(await leaveBlocked(other)).toBe(true);
        await expect.poll(() => other.evaluate(async key =>
          (await navigator.locks.query()).pending.some(item => item.name === key), name)).toBe(true);
      }
      await page.bringToFront();
      await page.locator('[data-wbs-cell="design:name"]').fill("Reload edit");
      await page.getByRole("button", { name: "Save version", exact: true }).click();
      await expect(page.getByTestId("save-status")).toContainText("Unsaved");
      await page.reload({ waitUntil: "commit" });
      expect(await readStored(other)).toEqual(before);
    } finally {
      await other.evaluate(() => window.__releaseSave());
    }
    await saved(page);
    const { project, versions } = await readStored(page);
    const expectedName = winner === "pending edit" ? "Reload edit" : winner === "other plan" ? "Other plan" : "Design";
    await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue(expectedName);
    expect(project.tasks[0].name).toBe(expectedName);
    expect(versions).toHaveLength(winner === "other plan" ? 1 : 2);
    if (versions.length === 2) expect(versions[0].rawTasks[0].name).toBe(expectedName);
    expect(versions.at(-1).name).toBe("Existing baseline");
    expect(await page.evaluate(() => sessionStorage.getItem("pm_reload_pending_v1"))).toBeNull();
    const notice = page.getByTestId("reload-backup");
    if (winner === "pending edit") {
      await expect(other.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
      await expect(notice).toHaveCount(0);
      await screenshot(page, testInfo, "recovered-after-reload.png");
    } else {
      // The winning copy stays in the editor. Its ordinary export must
      // remain independent of the interrupted tab's project AND history.
      const current = await exportJSON(page);
      expect(current.tasks[0].name).toBe(expectedName);
      expect(current.versions).toEqual(versions);
      await expect(notice).toContainText("your edits from before the reload were not applied");
      const event = page.waitForEvent("download");
      await notice.getByRole("button", { name: "Download earlier edits as JSON" }).click();
      const file = await event;
      expect(file.suggestedFilename()).toContain("-before-reload_");
      const copy = JSON.parse(await readFile(await file.path(), "utf8"));
      expect(copy.tasks[0].name).toBe("Reload edit");
      expect(copy.versions).toHaveLength(2);
      expect(copy.versions[0].rawTasks).toEqual(copy.tasks);
      expect(copy.versions[1].name).toBe("Existing baseline");
      expect(await readStored(page)).toEqual({ project, versions });
      await screenshot(page, testInfo, "export-interrupted-edit.png");
      if (winner === "other plan") {
        const close = notice.getByRole("button", { name: "Close" });
        await close.click();
        await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
        await expect(notice).toBeVisible();
        await close.click();
        await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
        await expect(notice).toHaveCount(0);
      }
    }
    await page.reload();
    await saved(page);
    await expect(notice).toHaveCount(0);
    expect(await readStored(page)).toEqual({ project, versions });
  });
}

test("a cleared plan stays empty when edits from before reload can be backed up", async ({ page }) => {
  await page.goto("/project_scheduler.html");
  await saved(page);
  // Model both keys disappearing before the same tab can collect its retry.
  await page.evaluate(({ versions, schemaVersion, exportedAt, ...project }) => {
    const previous = [localStorage.pm_project, localStorage.pm_versions];
    sessionStorage.setItem("pm_reload_pending_v1", JSON.stringify({
      entry: navigation.currentEntry.id, at: Date.now(), previous,
      edit: { project: { projectName: "Interrupted", ...project }, versions },
    }));
    localStorage.removeItem("pm_project");
    localStorage.removeItem("pm_versions");
  }, fixture());
  await page.reload();
  const notice = page.getByTestId("reload-backup");
  await expect(notice).toBeVisible();
  await expect(page.getByTestId("save-status")).toContainText("Sample plan");
  await page.waitForTimeout(1100);
  expect(await readStored(page)).toEqual({ project: null, versions: null });
  const event = page.waitForEvent("download");
  await notice.getByRole("button", { name: "Download earlier edits as JSON" }).click();
  const data = JSON.parse(await readFile(await (await event).path(), "utf8"));
  expect(data.projectName).toBe("Interrupted");
  expect(data.tasks[0].name).toBe("Design");
  expect(data.versions[0].name).toBe("Existing baseline");
  expect(await readStored(page)).toEqual({ project: null, versions: null });
});

for (const historyFirst of [false, true]) {
  test(`confirmed reload recovers both values after a failed ${historyFirst ? "plan" : "history"} write and failed rollback`, async ({ page, context }, testInfo) => {
    const other = await openLocalTabs(page, context);
    page.on("dialog", dialog => dialog.accept());
    await page.evaluate(() => {
      const set = Storage.prototype.setItem;
      let writes = 0;
      Storage.prototype.setItem = function (key, value) {
        if (this === localStorage && (key === "pm_project" || key === "pm_versions") && ++writes > 1) {
          throw new DOMException("Simulated write outage", "SecurityError");
        }
        return set.call(this, key, value);
      };
    });
    const name = historyFirst ? "New" : "New baseline after import";
    await upload(page, { ...fixture(), projectName: "New plan", versions: [
      { ...fixture().versions[0], name, createdAt: 2 },
    ] });
    await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.getByTestId("save-status")).toHaveText("Could not save");
    await expect(other.getByTestId("save-status")).toContainText("changed elsewhere");
    expect((await readStored(page)).project.projectName).toBe(historyFirst ? "" : "New plan");
    expect((await readStored(page)).versions[0].name).toBe(historyFirst ? name : "Existing baseline");
    expect(await page.evaluate(() => sessionStorage.getItem("pm_reload_pending_v1"))).toBeNull();
    await expect(page.getByRole("alert")).toContainText("plan and version history may not match");
    const backup = await exportJSON(page, true);
    expect(backup.versions[0].name).toBe(name);

    // A tab opened after both failures missed the storage events. The
    // interrupted save must not become a new editable, apparently saved plan.
    const mixed = await readStored(page);
    const fresh = await context.newPage();
    fresh.on("pageerror", error => browserErrors.get(page).push(error.message));
    await fresh.setViewportSize({ width: 320, height: 640 });
    await fresh.goto("/project_scheduler.html");
    await expect(fresh.getByRole("alert")).toContainText("A save was interrupted");
    await expect(fresh.locator("[data-wbs-cell]")).toHaveCount(0);
    await expect(fresh.getByTestId("save-status")).toHaveCount(0);
    expect(await readStored(fresh)).toEqual(mixed);
    expect(await leaveBlocked(fresh)).toBe(false);
    expect(await fresh.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await screenshot(fresh, testInfo, `paused-${historyFirst ? "plan" : "history"}.png`);
    await page.reload();
    await saved(page);
    expect(stripped(await exportJSON(page))).toEqual(stripped(backup));
    await fresh.getByRole("button", { name: "Reload this page" }).click();
    await saved(fresh);
    expect(stripped(await exportJSON(fresh))).toEqual(stripped(backup));
    expect((await readStored(page)).versions[0].name).toBe(name);
    expect(await page.evaluate(() => sessionStorage.getItem("pm_reload_pending_v1"))).toBeNull();
    await page.getByRole("button", { name: /^Versions/ }).click();
    await screenshot(page, testInfo, `retried-${historyFirst ? "plan" : "history"}.png`);
  });
}

test("a failed history write keeps the prior plan intact while the imported copy can be backed up and retried", async ({ page, context }) => {
  const other = await openLocalTabs(page, context);
  const before = await readStored(page);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === "pm_versions") {
        Storage.prototype.setItem = set;
        throw new DOMException("Simulated full storage", "QuotaExceededError");
      }
      return set.call(this, key, value);
    };
  });
  await upload(page, {
    ...fixture(), projectName: "Imported plan",
    versions: [{ id: "new", name: "Imported baseline", createdAt: 2, tasks: [] }],
  });
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByTestId("save-status")).toHaveText("Could not save");
  expect(await readStored(other)).toEqual(before);
  expect(await leaveBlocked(page)).toBe(true);
  await expect(page.getByText("Your changes are still on this screen.", { exact: false })).toBeVisible();
  const fresh = await context.newPage();
  await fresh.goto("/project_scheduler.html");
  await saved(fresh);
  expect(await readStored(fresh)).toEqual(before);
  await fresh.close();
  const backup = await exportJSON(page, true);
  expect(backup.projectName).toBe("Imported plan");
  expect(backup.versions.map(v => v.name)).toEqual(["Imported baseline", "Existing baseline"]);
  await saved(other);
  await page.getByRole("button", { name: "Retry saving" }).click();
  await saved(page);
  await expect(other.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
  await page.reload();
  await saved(page);
  const restored = await readStored(page);
  expect(restored.project.projectName).toBe(backup.projectName);
  expect(restored.versions).toEqual(backup.versions);
});

for (const key of ["pm_project", "pm_versions"]) {
  test(`a settled ${key} save failure allows a separate download after reload without retrying`, async ({ page, context }, testInfo) => {
    const other = await openLocalTabs(page, context);
    const before = await readStored(other);
    await page.bringToFront();
    await page.evaluate(key => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if (this === localStorage && name === key) throw new DOMException("Simulated quota", "QuotaExceededError");
        return set.call(this, name, value);
      };
    }, key);
    await page.locator('[data-wbs-cell="design:name"]').fill("Only in this edit");
    await page.getByRole("button", { name: "Save version", exact: true }).click();
    await expect(page.getByTestId("save-status")).toHaveText("Could not save");
    expect(await readStored(other)).toEqual(before);
    page.on("dialog", dialog => dialog.accept());
    await page.reload();
    await saved(page);
    const notice = page.getByTestId("reload-backup");
    await expect(notice).toContainText("unsaved edits");
    await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue("Design");
    const event = page.waitForEvent("download");
    await notice.getByRole("button", { name: "Download earlier edits as JSON" }).click();
    const copy = JSON.parse(await readFile(await (await event).path(), "utf8"));
    expect(copy.tasks[0].name).toBe("Only in this edit");
    expect(copy.versions[0].rawTasks).toEqual(copy.tasks);
    expect(copy.versions.slice(1)).toEqual(before.versions);
    expect(await readStored(other)).toEqual(before);
    await screenshot(page, testInfo, `unsaved-${key}.png`);
    await page.reload();
    await saved(page);
    await expect(notice).toHaveCount(0);
    expect(await readStored(page)).toEqual(before);
  });
}

test("a reload after a conflict does not offer an already saved edit as unsaved", async ({ page, context }) => {
  const other = await openLocalTabs(page, context);
  await page.locator('[data-wbs-cell="design:name"]').fill("Already saved");
  await saved(page);
  await other.reload();
  await saved(other);
  await other.locator('[data-wbs-cell="design:name"]').fill("Updated elsewhere");
  await saved(other);
  await expect(page.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
  page.on("dialog", dialog => dialog.accept());
  await page.reload();
  await saved(page);
  await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue("Updated elsewhere");
  await expect(page.getByTestId("reload-backup")).toHaveCount(0);
});

test("overlapping native saves keep the winning plan and history together and the other edit exportable", async ({ page, context }, testInfo) => {
  const other = await openLocalTabs(page, context);
  const before = await readStored(page);
  const lock = "project-scheduler:pm_project:pm_versions";
  // Queue both real autosavers behind one holder, without relying on timing
  // between renderer processes or replacing localStorage with a shared mock.
  await page.evaluate(name => new Promise((ready, reject) => {
    navigator.locks.request(name, () => new Promise(release => {
      window.__releasePair = release;
      ready();
    })).catch(reject);
  }), lock);
  const tabs = [page, other];
  const names = ["First editor", "Second editor"];
  try {
    await Promise.all(tabs.map(async (tab, i) => {
      await tab.locator('[data-wbs-cell="design:name"]').fill(names[i]);
      await tab.getByRole("button", { name: "Save version", exact: true }).click();
      expect(await leaveBlocked(tab)).toBe(true);
    }));
    await expect.poll(() => page.evaluate(async name =>
      (await navigator.locks.query()).pending.filter(item => item.name === name).length, lock)).toBe(2);
    expect(await readStored(page)).toEqual(before);
  } finally {
    await page.evaluate(() => window.__releasePair());
  }

  await expect.poll(async () => (await readStored(page)).versions.length).toBe(2);
  const latest = await readStored(page);
  const winner = names.indexOf(latest.project.tasks[0].name);
  expect(winner).toBeGreaterThanOrEqual(0);
  expect(latest.versions[0].rawTasks[0].name).toBe(names[winner]);
  await saved(tabs[winner]);
  const stale = tabs[1 - winner];
  await expect(stale.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
  const backup = await exportJSON(stale, true);
  expect(backup.tasks[0].name).toBe(names[1 - winner]);
  expect(backup.versions[0].rawTasks[0].name).toBe(names[1 - winner]);
  expect(await readStored(stale)).toEqual(latest);
  await screenshot(stale, testInfo, "overlapping-save-backup.png");
});

test("a stale tab keeps its edits available for backup without replacing another tab's plan or history", async ({ page, context }, testInfo) => {
  const other = await openLocalTabs(page, context);
  await other.locator('[data-wbs-cell="design:name"]').fill("New design");
  await other.getByRole("button", { name: "Save version", exact: true }).click();
  await saved(other);
  const latest = await readStored(other);
  expect(latest.project.tasks[0].name).toBe("New design");
  expect(latest.versions).toHaveLength(2);

  await expect(page.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
  await expect(page.getByRole("button", { name: "Retry saving" })).toHaveCount(0);
  await page.locator('[data-wbs-cell="build:name"]').fill("My local edit");
  const backup = await exportJSON(page, true);
  expect(backup.tasks.map(task => task.name)).toEqual(["Design", "My local edit"]);
  expect(backup.versions).toHaveLength(1);
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(page.getByText(/Added version .*Export JSON to keep it/)).toBeVisible();
  const withLocalVersion = await exportJSON(page, true);
  expect(withLocalVersion.versions[0].rawTasks[1].name).toBe("My local edit");
  await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
  await expect(page.getByTestId("save-status")).toContainText("自動保存を停止中");
  await expect(page.getByRole("button", { name: "JSONへ退避" })).toBeVisible();
  await saved(other); // Changing the display language is not a new plan revision.
  await screenshot(page, testInfo, "stale-plan-backup-ja.png");
  await page.waitForTimeout(1000); // The stale tab's ordinary debounce would have fired.
  expect(await readStored(page)).toEqual(latest);

  page.on("dialog", dialog => dialog.accept());
  await page.reload();
  await expect(page.getByTestId("save-status")).toHaveText("このブラウザに保存済み");
  await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue("New design");
  const notice = page.getByTestId("reload-backup");
  await expect(notice).toContainText("再読み込み前");
  const event = page.waitForEvent("download");
  await notice.getByRole("button", { name: "再読み込み前の編集をJSONへ退避" }).click();
  const copy = JSON.parse(await readFile(await (await event).path(), "utf8"));
  expect(stripped(copy)).toEqual(stripped(withLocalVersion));
  expect(await readStored(page)).toEqual(latest);
});

test("direct HTML tabs pause after an edit even when their storage views are isolated", async ({ page, context }) => {
  const other = await context.newPage();
  other.on("pageerror", error => browserErrors.get(page).push(error.message));
  for (const tab of [page, other]) {
    // Simulate two file: renderers that cannot see one another's localStorage.
    // Keep the browser's real BroadcastChannel and the distributed app.
    await tab.addInitScript(data => {
      const { versions, ...project } = data;
      const values = new Map([
        ["pm_ui_locale", '"en"'], ["pm_project", JSON.stringify(project)], ["pm_versions", JSON.stringify(versions)],
      ]);
      Object.defineProperty(window, "localStorage", {
        value: { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
      });
      window.__notices = [];
      const send = BroadcastChannel.prototype.postMessage;
      BroadcastChannel.prototype.postMessage = function (data) {
        window.__notices.push(data);
        return send.call(this, data);
      };
    }, fixture());
    await tab.goto(new URL("../../project_scheduler.html", import.meta.url).href);
    await saved(tab);
    expect(await tab.evaluate(() => window.__notices)).toEqual([]);
  }
  await saved(page);
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await expect(other.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
  expect(await page.evaluate(() => window.__notices)).toEqual(["changed"]);
  expect((await readStored(page)).versions).toHaveLength(2);
  expect((await readStored(other)).versions).toHaveLength(1);
  await other.locator('[data-wbs-cell="design:name"]').fill("Local edit");
  expect((await exportJSON(other, true)).tasks[0].name).toBe("Local edit");
  await other.waitForTimeout(1000);
  expect((await readStored(other)).project.tasks[0].name).toBe("Design");
  expect(await other.evaluate(() => window.__notices)).toEqual([]);
});

test("a history-only update blocks a pending edit even if the storage event is missed", async ({ page, context }) => {
  await page.addInitScript(() => window.addEventListener("storage", event => event.stopImmediatePropagation()));
  const other = await openLocalTabs(page, context);
  const before = await readStored(page);
  await other.getByRole("button", { name: "Save version", exact: true }).click();
  await saved(other);
  const latest = await readStored(other);
  expect(latest.project).toEqual(before.project);
  expect(latest.versions).toHaveLength(2);
  await saved(page); // No event arrived. The write itself must catch the conflict.
  await page.locator('[data-wbs-cell="design:name"]').fill("Stale name");
  await expect(page.getByTestId("save-status")).toContainText("Browser data changed elsewhere");
  expect(await readStored(page)).toEqual(latest);
  expect((await exportJSON(page, true)).tasks[0].name).toBe("Stale name");
});

test("a paused restore can offer new edits after reload without authorization to replace the damaged history", async ({ page }) => {
  const setup = await page.addInitScript(({ tasks, resources, sprints }) => {
    localStorage.pm_project = JSON.stringify({ tasks, resources, sprints });
    localStorage.pm_versions = "{broken";
  }, fixture());
  await page.goto("/project_scheduler.html");
  await setup.dispose();
  const original = () => page.evaluate(() => [localStorage.pm_project, localStorage.pm_versions]);
  const before = await original();
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  await page.locator('[data-wbs-cell="design:name"]').fill("Only in this tab");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  page.on("dialog", dialog => dialog.accept());
  await page.reload();
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  await expect(page.locator('[data-wbs-cell="design:name"]')).toHaveValue("Design");
  const event = page.waitForEvent("download");
  await page.getByTestId("reload-backup").getByRole("button", { name: "Download earlier edits as JSON" }).click();
  const copy = JSON.parse(await readFile(await (await event).path(), "utf8"));
  expect(copy.tasks[0].name).toBe("Only in this tab");
  expect(copy.versions[0].rawTasks).toEqual(copy.tasks);
  expect(await original()).toEqual(before);
});

test("a pending replacement of unreadable data can be backed up after reload without applying it", async ({ page, context }, testInfo) => {
  // Use the browser store. No host API or fixture reset on reload.
  const setup = await page.addInitScript(versions => {
    localStorage.pm_project = "{broken";
    localStorage.pm_versions = JSON.stringify(versions);
  }, fixture().versions);
  await page.goto("/project_scheduler.html");
  await setup.dispose();
  const badge = page.getByTestId("save-status");
  await expect(badge).toContainText("automatic saving paused");
  const original = () => page.evaluate(() => [localStorage.pm_project, localStorage.pm_versions]);
  const before = await original();
  const other = await context.newPage();
  await other.goto("/project_scheduler.html");
  await expect(other.getByTestId("save-status")).toContainText("automatic saving paused");
  await page.bringToFront();
  await upload(page, { ...fixture(), projectName: "Replacement" });
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await page.locator('[data-wbs-cell="design:name"]').fill("Only in the pending replacement");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  const intended = await exportJSON(page, true);
  expect(intended.versions[0].rawTasks[0].name).toBe("Only in the pending replacement");

  const lock = "project-scheduler:pm_project:pm_versions";
  await other.evaluate(name => new Promise((ready, reject) => {
    navigator.locks.request(name, () => new Promise(release => {
      window.__releaseSave = release;
      ready();
    })).catch(reject);
  }), lock);
  page.on("dialog", dialog => dialog.accept());
  try {
    await page.getByRole("button", { name: "Retry saving", exact: true }).click();
    await dialog.getByRole("button", { name: "Retry saving", exact: true }).click();
    await page.waitForFunction(async name => (await navigator.locks.query()).pending.some(l => l.name === name), lock);
    await page.reload({ waitUntil: "commit" });
  } finally {
    await other.evaluate(() => window.__releaseSave());
  }

  await expect(badge).toContainText("automatic saving paused");
  const notice = page.getByTestId("reload-backup");
  await expect(notice).toContainText("could not be restored");
  await page.setViewportSize({ width: 320, height: 640 });
  const help = page.getByText("This backup contains only what is on screen.", { exact: false });
  await expect(help).toBeVisible();
  expect(await help.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(180);
  await expect(notice.getByRole("button", { name: "Download earlier edits as JSON" })).toBeInViewport();
  expect(await page.evaluate(() => sessionStorage.getItem("pm_reload_pending_v1"))).toBeNull();
  expect(await original()).toEqual(before);
  expect(await exportJSON(page, true)).toMatchObject({ tasks: [], versions: fixture().versions });
  await screenshot(page, testInfo, "interrupted-replacement.png");
  const event = page.waitForEvent("download");
  await notice.getByRole("button", { name: "Download earlier edits as JSON" }).click();
  const copy = JSON.parse(await readFile(await (await event).path(), "utf8"));
  expect(stripped(copy)).toEqual(stripped(intended));
  expect(await original()).toEqual(before);
});

test("an invalid matching retry cannot bypass the restore warning or offer a broken download", async ({ page }) => {
  await page.goto("/project_scheduler.html");
  await saved(page);
  await page.evaluate(({ versions, schemaVersion, exportedAt, ...plan }) => {
    localStorage.pm_versions = "{broken";
    sessionStorage.setItem("pm_reload_pending_v1", JSON.stringify({
      entry: navigation.currentEntry.id, at: Date.now(),
      previous: [localStorage.pm_project, localStorage.pm_versions],
      edit: { project: { ...plan, projectName: "Invalid", tasks: [null] }, versions },
    }));
  }, fixture());
  await page.reload();
  await expect(page.getByTestId("save-status")).toContainText("automatic saving paused");
  await expect(page.getByTestId("reload-backup")).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.pm_versions)).toBe("{broken");
  expect(await page.evaluate(() => sessionStorage.getItem("pm_reload_pending_v1"))).toBeNull();
});
