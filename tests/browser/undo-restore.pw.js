import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const fixture = (levelingOn = true) => ({
  schemaVersion: 1,
  tasks: [
    { id: "design", name: "Design", parentId: null, order: 0, startDate: "2026-10-01", duration: 2, assigneeId: "r1", sprintIds: ["s1"], predecessors: [] },
    { id: "build", name: "Build", parentId: null, order: 1, startDate: "2026-10-01", duration: 2, assigneeId: "r1", sprintIds: ["s1"], predecessors: [] },
    { id: "test", name: "Test", parentId: null, order: 2, startDate: "2026-10-01", duration: 1, assigneeId: null, sprintIds: [], predecessors: [{ id: "build", type: "FS", lag: 0 }] },
  ],
  resources: [{ id: "r1", name: "Engineer", weeklyCapacity: 2, monthlyCapacity: 20 }],
  sprints: [{ id: "s1", name: "October", startDate: "2026-10-01", endDate: "2026-10-30", order: 0 }],
  versions: [], levelingOn,
  calendarExceptions: [{ date: "2026-10-07", type: "holiday", name: "Test holiday" }],
});
const cell = (page, task, column = "name") => page.locator(`[data-wbs-cell="${task}:${column}"]`);
const undo = page => page.getByRole("button", { name: "Undo", exact: true }).click();
const redo = page => page.getByRole("button", { name: "Redo", exact: true }).click();
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("pm_project")));
const errors = new WeakMap();
test.beforeEach(async ({ page }) => {
  errors.set(page, []);
  page.on("pageerror", error => errors.get(page).push(error.message));
});
test.afterEach(async ({ page }) => { expect(errors.get(page)).toEqual([]); });
async function boot(page, data = fixture()) {
  await page.addInitScript(data => {
    if (!localStorage.getItem("undo-fixture")) {
      const { versions, ...plan } = data;
      localStorage.setItem("pm_project", JSON.stringify(plan));
      localStorage.setItem("pm_versions", JSON.stringify(versions));
      localStorage.setItem("pm_ui_locale", JSON.stringify("en"));
      localStorage.setItem("undo-fixture", "true");
    }
  }, data);
  await page.goto("/project_scheduler.html");
  await saved(page);
}
async function snapshot(page, name) {
  await page.getByRole("button", { name: /^Versions/ }).click();
  await page.getByRole("textbox", { name: "Version name", exact: true }).fill(name);
  await page.getByRole("button", { name: "Save current schedule", exact: true }).click();
  await saved(page);
}
async function exportJSON(page) {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Export JSON", exact: true }).click();
  return JSON.parse(await readFile(await (await download).path(), "utf8"));
}
async function evidence(page, testInfo, name) {
  const path = testInfo.outputPath(name);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(name, { path, contentType: "image/png" });
}
async function restore(page, name, accept = true) {
  const row = page.getByRole("row").filter({ has: page.locator(`input[value="${name}"]`) });
  await row.getByRole("button", { name: /^Restore/ }).click();
  await page.getByRole("button", { name: accept ? "Restore" : "Cancel", exact: true }).click();
  await saved(page);
}

test("keyboard restore cannot delete the version behind the confirmation", async ({ page }) => {
  await boot(page);
  await snapshot(page, "Keep me");
  await page.getByRole("button", { name: "WBS / Gantt", exact: true }).click();
  await cell(page, "design").fill("Unsaved in version");
  await page.getByRole("button", { name: /^Versions/ }).click();
  await expect.poll(async () => (await stored(page)).tasks[0].name).toBe("Unsaved in version");
  const opener = page.getByRole("button", { name: /^Restore this version/ });
  const dialog = page.getByRole("dialog", { name: /restore/i });
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const confirm = dialog.getByRole("button", { name: "Restore" });
  await opener.press("Enter");
  await expect(cancel).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(opener).toBeFocused();

  await opener.press("Enter");
  await page.keyboard.press("Shift+Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cancel).toBeFocused();
  await cancel.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(dialog).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).focus();
  await expect(cancel).toBeFocused();
  await dialog.locator("p").click();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Escape");
  await expect(opener).toBeFocused();
  expect((await exportJSON(page)).tasks[0].name).toBe("Unsaved in version");

  // Before the fix Tab moved from Restore to the background Delete button.
  await opener.press("Enter");
  await page.keyboard.press("Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await stored(page)).tasks[0].name).toBe("Design");
  await page.reload();
  await saved(page);
  await page.getByRole("button", { name: /^Versions/ }).click();
  await expect(page.locator('input[value="Keep me"]')).toHaveCount(1);
  await expect(opener).toBeEnabled();
});

test("issue dialogs keep focus on their controls and return it to the opener", async ({ page }) => {
  const data = fixture(false);
  data.sprints[0].endDate = "2026-10-01";
  await boot(page, data);
  for (const name of [/conflict.*with sprint periods/, /^Dependency issues \d+$/]) {
    const opener = page.getByRole("button", { name });
    await opener.press("Enter");
    const dialog = page.getByRole("dialog");
    const close = dialog.getByRole("button", { name: "Close", exact: true });
    await expect(close.first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(close.last()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(close.first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
  }
});

test("continuous cell input, same-cell re-edit and separate cells undo as committed operations", async ({ page }, testInfo) => {
  await boot(page);
  await cell(page, "design").press("End");
  await cell(page, "design").pressSequentially(" revised");
  await cell(page, "design").press("Enter");
  await expect(cell(page, "build")).toBeFocused();
  await undo(page);
  await expect(cell(page, "design")).toHaveValue("Design");
  await redo(page);
  await expect(cell(page, "design")).toHaveValue("Design revised");
  await evidence(page, testInfo, "48-cell-edit-redo.png");
  await cell(page, "design").press("End");
  await cell(page, "design").pressSequentially(" again");
  await cell(page, "build").fill("Build second");
  await cell(page, "build").blur();
  await undo(page);
  await expect(cell(page, "build")).toHaveValue("Build");
  await expect(cell(page, "design")).toHaveValue("Design revised again");
  await undo(page);
  await expect(cell(page, "design")).toHaveValue("Design revised");
  await undo(page);
  await expect(cell(page, "design")).toHaveValue("Design");
});

test("native input undo never consumes a previously committed task operation", async ({ page }) => {
  await boot(page);
  await cell(page, "design").fill("Committed design");
  await cell(page, "build").press("End");
  await cell(page, "build").pressSequentially(" local");
  await cell(page, "build").press("Control+z");
  await expect(cell(page, "build")).toHaveValue("Build");
  await expect(cell(page, "design")).toHaveValue("Committed design");
  await cell(page, "build").blur();
  await undo(page);
  await expect(cell(page, "design")).toHaveValue("Design");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
});

test("no-op confirmations retain redo; a new committed edit discards it", async ({ page }) => {
  await boot(page);
  await cell(page, "design").fill("Changed");
  await undo(page);
  await cell(page, "design").focus();
  await cell(page, "design").blur();
  await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeEnabled();
  await cell(page, "design").fill("Temporary");
  await cell(page, "design").fill("Design");
  await cell(page, "design").blur();
  await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeEnabled();
  await cell(page, "design").fill("New branch");
  await cell(page, "design").blur();
  await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeDisabled();
});

test("IME composition does not trigger Enter, navigation, indent or app Undo", async ({ page }) => {
  await boot(page);
  const input = cell(page, "design");
  await input.focus();
  await input.dispatchEvent("compositionstart", { data: "設" });
  await input.fill("設計中");
  // Synthetic IME lifecycle verifies app handlers, not an operating-system candidate window.
  // Dispatch keys without native defaults; a real IME owns Tab/arrows while composing.
  for (const key of ["Enter", "ArrowDown", "Tab", "z"]) {
    await input.dispatchEvent("keydown", { key, isComposing: true, keyCode: 229, ctrlKey: key === "z" });
  }
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("設計中");
  await input.dispatchEvent("compositionend", { data: "設計中" });
  await input.press("Enter");
  await expect(cell(page, "build")).toBeFocused();
  await undo(page);
  await expect(input).toHaveValue("Design");
});

test("paste, indent, row reorder and scheduling remain separate reversible operations", async ({ page }) => {
  await boot(page, fixture(false));
  await cell(page, "build").fill("Typed build");
  await cell(page, "build").evaluate(input => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "Pasted build");
    input.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(cell(page, "build")).toHaveValue("Pasted build");
  await undo(page);
  await expect(cell(page, "build")).toHaveValue("Typed build");
  await undo(page);
  await expect(cell(page, "build")).toHaveValue("Build");
  await cell(page, "build").press("Tab");
  await saved(page);
  await expect.poll(async () => (await stored(page)).tasks.find(task => task.id === "build").parentId).toBe("design");
  await undo(page);
  await saved(page);
  await expect.poll(async () => (await stored(page)).tasks.find(task => task.id === "build").parentId).toBeNull();
  await redo(page); await undo(page);
  const grips = page.getByTitle("Drag to reorder");
  const first = await grips.first().boundingBox();
  const last = await grips.last().boundingBox();
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(last.x + last.width / 2, last.y + last.height + 10, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator("[data-wbs-row-id]").first()).toHaveAttribute("data-wbs-row-id", "build");
  await undo(page);
  await expect(page.locator("[data-wbs-row-id]").first()).toHaveAttribute("data-wbs-row-id", "design");
  await redo(page); await undo(page);
  await page.getByRole("button", { name: "Run auto-scheduling", exact: true }).click();
  await saved(page);
  // A previous Saved badge can still be visible before the latest autosave effect runs.
  // Wait for the intended persisted value before reading the complete schedule.
  await expect.poll(async () => (await stored(page)).tasks.find(task => task.id === "test").startDate).not.toBe("2026-10-01");
  const scheduled = (await stored(page)).tasks;
  await page.keyboard.press("Control+z"); // header focus, outside a text input
  await saved(page);
  await expect.poll(async () => (await stored(page)).tasks.find(task => task.id === "test").startDate).toBe("2026-10-01");
  await redo(page); await saved(page);
  await expect.poll(async () => (await stored(page)).tasks).toEqual(scheduled);
});

for (const leveling of [true, false]) {
  test(`restore returns every raw input and leveling=${leveling}, then resets Undo/Redo`, async ({ page }, testInfo) => {
    const initial = fixture(leveling);
    await boot(page, initial);
    await snapshot(page, "Saved conditions");
    const before = (await exportJSON(page)).versions[0];
    expect(before.rawLevelingOn).toBe(leveling);
    await page.getByLabel("Enable resource leveling").setChecked(!leveling);
    await page.getByRole("button", { name: "Resources", exact: true }).click();
    await page.locator('input[type="number"]').first().fill("5");
    await page.getByRole("button", { name: /^Sprints/ }).click();
    await page.locator('input[type="date"]').first().fill("2026-10-05");
    await page.getByRole("button", { name: /^Calendar/ }).click();
    await page.locator('input[value="Test holiday"]').fill("Changed holiday");
    await page.getByRole("button", { name: "WBS / Gantt", exact: true }).click();
    await cell(page, "design").fill("Changed design");
    await page.getByRole("button", { name: /^Versions/ }).click();
    await restore(page, "Saved conditions", false);
    expect((await exportJSON(page)).tasks[0].name).toBe("Changed design");
    await restore(page, "Saved conditions");
    const restored = await exportJSON(page);
    for (const key of ["tasks", "resources", "sprints", "calendarExceptions", "levelingOn"]) expect(restored[key]).toEqual(initial[key]);
    await snapshot(page, "Restored conditions");
    expect((await exportJSON(page)).versions[0].tasks).toEqual(before.tasks);
    await page.getByRole("button", { name: "WBS / Gantt", exact: true }).click();
    await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Redo", exact: true })).toBeDisabled();
    await evidence(page, testInfo, `48-restored-leveling-${leveling}.png`);
    await page.reload(); await saved(page);
    expect((await exportJSON(page)).levelingOn).toBe(leveling);
  });
}

function legacySeries() {
  const initial = fixture(false);
  initial.tasks = [{
    id: "series", name: "Weekly check", parentId: null, order: 0, startDate: "2026-10-06", duration: 1,
    progress: 0, predecessors: [], recurrence: { frequency: "weekly", interval: 1, endDate: "2026-10-20" },
  }];
  initial.versions = [{
    id: "legacy", name: "Legacy", createdAt: 1, tasks: [
      { id: "series", name: "Weekly check", schedStart: "2026-10-06", occurrences: [
        { occurrenceDate: "2026-10-06", schedStart: "2026-10-01", schedFinish: "2026-10-02" },
        { occurrenceDate: "2026-10-20", schedStart: "2026-10-29", schedFinish: "2026-10-30", skipped: true },
      ] },
      { id: "ordinary", name: "Ordinary", schedStart: "2026-10-14", schedFinish: "2026-10-14" },
      { id: "no-finish", name: "Incomplete", schedStart: "2026-11-05" },
    ],
  }];
  return initial;
}

test("Versions reveals each saved name and date by keyboard, including missing and moved dates", async ({ page }, testInfo) => {
  const data = legacySeries();
  data.versions[0].createdAt = Date.UTC(2026, 9, 1);
  data.versions.unshift({ id: "next", name: "Legacy", createdAt: Date.UTC(2026, 9, 5), tasks: [
    { id: "ordinary", name: "Revised", schedStart: "2026-10-18", schedFinish: "2026-10-19" },
    { id: "another", name: "Ordinary", schedStart: "2027-07-01", schedFinish: "2027-07-05" },
  ] });
  await boot(page, data);
  const before = await exportJSON(page);
  await page.getByRole("button", { name: /^Versions/ }).click();
  for (const check of await page.getByRole("checkbox", { name: /^Compare "/ }).all()) await check.check();
  const toggle = name => page.getByRole("button", { name: new RegExp("Saved dates.*" + name) });
  const panel = page.getByRole("region", { name: /^Saved dates/ });
  await expect(panel).toHaveCount(0);
  await toggle("Revised").focus();
  await page.keyboard.press("Enter");
  await expect(toggle("Revised")).toHaveAttribute("aria-expanded", "true");
  await expect(panel.locator("dt")).toHaveText(["#1 · Legacy", "#2 · Legacy"]);
  await expect(panel.locator("dd")).toContainText(["Revised", "Ordinary"]);
  await expect(panel.locator("time")).toHaveText(["10/18/2026", "10/19/2026", "10/14/2026", "10/14/2026"]);
  await page.setViewportSize({ width: 390, height: 844 });
  const scroll = page.locator("[data-version-chart]");
  await scroll.evaluate(el => { el.scrollLeft = el.scrollWidth; });
  await expect(toggle("Revised")).toBeInViewport();
  expect(await panel.evaluate(el => el.getBoundingClientRect().left >= 0 &&
    el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await evidence(page, testInfo, "saved-dates-narrow.png");
  await toggle("Weekly check").click();
  await expect(toggle("Revised")).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toContainText("No matching task in this version");
  await expect(panel).toContainText("2026-10-06");
  await expect(panel).toContainText("Skipped");
  await expect(panel.locator("time")).toHaveText(["10/01/2026", "10/02/2026", "10/29/2026", "10/30/2026"]);
  await toggle("Incomplete").click();
  await expect(panel).toContainText("11/05/2026");
  await expect(panel).toContainText("Finish Not recorded");
  await page.keyboard.press("Space");
  await expect(panel).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 900 });
  const after = await exportJSON(page);
  expect(after.tasks).toEqual(before.tasks);
  expect(after.versions).toEqual(before.versions);
});

test("Versions fits each saved occurrence on the axis without a series finish date", async ({ page }) => {
  await boot(page, legacySeries());
  await page.getByRole("button", { name: /^Versions/ }).click();
  await expect(page.getByRole("cell", { name: "Oct 30, 2026", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: 'Compare "Legacy"' }).check();
  const series = page.locator('[data-version-task="series"]');
  await expect(series.locator("rect")).toHaveCount(2);
  await expect(series.locator('[data-version-occurrence="2026-10-06"]')).toHaveAttribute("x", "0");
  const last = series.locator('[data-version-occurrence="2026-10-20"]');
  expect(await last.evaluate(rect => rect.x.baseVal.value + rect.width.baseVal.value <= rect.ownerSVGElement.width.baseVal.value)).toBe(true);
  await expect(page.locator('[data-version-task="ordinary"] rect')).toHaveCount(1);
  await expect(page.locator('[data-version-task="no-finish"] rect')).toHaveCount(0);
});

test("focused occurrence names include the comparison only while a baseline is selected", async ({ page }) => {
  await boot(page, legacySeries());
  const bar = date => page.locator(`[data-series-id="series"][data-occurrence-date="${date}"]`);
  const first = bar("2026-10-06");
  await expect(first).toHaveAccessibleName(/Weekly check: original occurrence 2026-10-06/);
  const original = await first.getAttribute("aria-label");
  const select = page.getByRole("combobox", { name: /same project by task ID/ });
  await select.selectOption("legacy");
  await first.focus();
  await expect(first).toHaveAccessibleName(/original occurrence 2026-10-06.*Baseline .*4 days later than the baseline/);
  await expect(bar("2026-10-13")).toHaveAccessibleName(/original occurrence 2026-10-13.*No match in baseline/);
  await expect(bar("2026-10-20")).toHaveAccessibleName(/10 days earlier than the baseline.*Skipped/);
  await select.selectOption("");
  await expect(first).toHaveAccessibleName(original);
});

test("ID comparison survives renaming, indentation, reload and restore with pre-WBS versions", async ({ page }) => {
  const initial = fixture(false);
  initial.versions = Array.from({ length: 4 }, (_, i) => ({
    id: `old-${i}`, name: `Archive ${i}`, createdAt: i + 1, tasks: [
      { id: "build", name: "Previous name", schedStart: "2026-09-15", schedFinish: "2026-09-16" },
      { id: "removed", name: "Design", schedStart: "2026-09-01", schedFinish: "2026-09-01" },
      { id: "test", name: "Test", schedStart: "2026-10-01" },
    ],
  }));
  await boot(page, initial);
  await snapshot(page, "Original");
  await page.getByRole("button", { name: "WBS / Gantt", exact: true }).click();
  await cell(page, "build").fill("Revised");
  await cell(page, "build").press("Tab");
  await expect(page.locator('[data-wbs-row-id="build"]')).toHaveText("1.1");
  await saved(page);
  await page.reload();
  await saved(page);
  const before = await exportJSON(page);
  const select = page.getByRole("combobox", { name: /same project by task ID/ });
  await select.selectOption({ label: "Original" });
  await expect(page.locator('[data-baseline-row="build"]')).toContainText("±0");
  await select.selectOption("old-0");
  await expect(page.locator('[data-baseline-row="build"]')).toContainText("09/16/2026");
  await expect(page.locator('[data-baseline-row="design"]')).toHaveText("No match in baseline");
  await expect(page.locator('[data-baseline-row="test"]')).toHaveText("No match in baseline");
  await expect(page.locator("[data-baseline-task]")).toHaveCount(1);
  const bar = page.locator('[data-baseline-task="build"]');
  expect(Number(await bar.getAttribute("x")), "saved dates before the current chart start remain on the axis").toBeGreaterThanOrEqual(0);
  await page.getByRole("button", { name: /^Versions/ }).click();
  for (const checkbox of await page.getByRole("checkbox", { name: /^Compare "/ }).all()) await checkbox.check();
  const build = page.locator('[data-version-task="build"]');
  await expect(build.locator("rect")).toHaveCount(5);
  await expect(page.locator('[data-version-task="design"] rect')).toHaveCount(1);
  await expect(page.locator('[data-version-task="removed"] rect')).toHaveCount(4);
  expect(await build.locator("svg").evaluate(svg => [...svg.querySelectorAll("rect")].every(rect =>
    rect.y.baseVal.value + rect.height.baseVal.value <= svg.height.baseVal.value))).toBe(true);
  const after = await exportJSON(page);
  expect(after.tasks).toEqual(before.tasks);
  expect(after.versions).toEqual(before.versions);
  await restore(page, "Original");
  expect((await exportJSON(page)).tasks).toEqual(initial.tasks);
});

test("legacy snapshot keeps current leveling with a warning and comparison-only versions cannot restore", async ({ page }) => {
  const initial = fixture(true);
  initial.versions = [
    { id: "legacy", name: "Legacy", createdAt: 1, tasks: [], hasFullSnapshot: true, rawTasks: initial.tasks, rawResources: initial.resources, rawSprints: initial.sprints },
    { id: "compare", name: "Compare only", createdAt: 2, tasks: [], hasFullSnapshot: false },
  ];
  await boot(page, initial);
  await page.getByRole("button", { name: /^Versions/ }).click();
  const legacy = page.getByRole("row").filter({ has: page.locator('input[value="Legacy"]') });
  await legacy.getByRole("button", { name: /^Restore/ }).click();
  await expect(page.getByText(/This older version did not record resource leveling/)).toBeVisible();
  await page.getByRole("button", { name: "Restore", exact: true }).click();
  expect((await exportJSON(page)).levelingOn).toBe(true);
  await expect(page.getByRole("row").filter({ has: page.locator('input[value="Compare only"]') }).getByRole("button", { name: /cannot be restored/ })).toBeDisabled();
});

test("restoring a legacy calendar warns before removing exceptions and permits cancellation", async ({ page }, testInfo) => {
  const initial = fixture();
  initial.calendarExceptions.push({ date: "2026-10-10", type: "workday", name: "Work Saturday" });
  const raw = { tasks: [], createdAt: 1, rawTasks: initial.tasks, rawResources: initial.resources, rawSprints: initial.sprints };
  initial.versions = [
    { ...raw, id: "old", name: "Old" },
    { ...raw, id: "empty", name: "Recorded empty", rawCalendarExceptions: [], rawLevelingOn: false },
  ];
  await boot(page, initial);
  await page.getByRole("button", { name: /^Versions/ }).click();
  const dialog = page.getByRole("dialog");
  async function open(name) {
    const row = page.getByRole("row").filter({ has: page.locator(`input[value="${name}"]`) });
    await row.getByRole("button", { name: /^Restore/ }).click();
    await expect(dialog).toBeVisible();
  }
  const cancel = () => dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await open("Recorded empty");
  await expect(dialog).not.toContainText("did not record calendar exceptions");
  await cancel();
  await open("Old");
  await expect(dialog).toContainText("clear all current holiday and workday overrides (2 total)");
  await expect(dialog).toContainText("did not record resource leveling");
  await evidence(page, testInfo, "legacy-calendar-warning.png");
  await cancel();
  expect((await exportJSON(page)).calendarExceptions).toEqual(initial.calendarExceptions);

  await restore(page, "Old");
  expect((await stored(page)).calendarExceptions).toEqual([]);
  await open("Old");
  await expect(dialog).not.toContainText("did not record calendar exceptions");
  await expect(dialog).toContainText("did not record resource leveling");
  await cancel();
});

test("numeric and dependency cells commit on Enter without no-op history", async ({ page }) => {
  await boot(page);
  await cell(page, "design", "duration").fill("12");
  await cell(page, "design", "duration").press("Enter");
  await cell(page, "design", "duration").fill("15");
  await cell(page, "design", "duration").press("Enter");
  await undo(page);
  await expect(cell(page, "design", "duration")).toHaveValue("12");
  await undo(page);
  await expect(cell(page, "design", "duration")).toHaveValue("2");
  await cell(page, "build", "predecessors").fill("1FS");
  await cell(page, "build", "predecessors").press("Enter");
  await saved(page);
  await expect.poll(async () => (await stored(page)).tasks.find(task => task.id === "build").predecessors).toEqual([{ id: "design", type: "FS", lag: 0 }]);
  await cell(page, "build", "predecessors").focus();
  await cell(page, "build", "predecessors").press("Enter");
  await undo(page); await saved(page);
  await expect.poll(async () => (await stored(page)).tasks.find(task => task.id === "build").predecessors).toEqual([]);
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
});

test("task details cycle through the form without reaching Delete on the toolbar", async ({ page }) => {
  await boot(page);
  await cell(page, "design").focus();
  const opener = page.getByRole("button", { name: "Details", exact: true });
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Design", exact: true });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.locator("input").first()).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(close.last()).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(opener).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("detail name and multiline notes commit independently, including Escape dismissal", async ({ page }) => {
  await boot(page);
  await cell(page, "design").focus();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const name = page.locator(".max-w-lg").locator("input").first();
  await name.press("End");
  await name.pressSequentially(" detail");
  await name.press("Enter");
  const notes = page.getByPlaceholder("Enter notes about this task");
  await notes.pressSequentially("Line one");
  await notes.press("Enter");
  await notes.pressSequentially("Line two");
  await notes.press("Escape");
  await expect(notes).toHaveCount(0);
  await undo(page); await saved(page);
  await expect.poll(async () => (await stored(page)).tasks[0].name).toBe("Design detail");
  await expect.poll(async () => (await stored(page)).tasks[0].notes).toBeUndefined();
  await undo(page);
  await expect(cell(page, "design")).toHaveValue("Design");
});
