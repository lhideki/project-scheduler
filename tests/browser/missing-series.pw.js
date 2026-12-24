import { test, expect } from "@playwright/test";

const unknown = { id: "Former series", occurrenceDate: "2027-04-02", type: "SS", lag: 1 };
const marker = '?["Former series"]@2027-04-02SS+1';
const valid = { id: "a", type: "FS", lag: 0 };
const task = (id, order, predecessors = []) => ({
  id, name: "Task " + id, order, parentId: null, duration: 1, progress: 0, startDate: "2027-04-05", predecessors,
});
const read = page => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks);
const cell = (page, id) => page.locator('[data-wbs-cell="' + id + ':predecessors"]');
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");

async function boot(page, tasks) {
  await page.addInitScript(tasks => {
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], calendarExceptions: [], levelingOn: false });
    localStorage.pm_versions = "[]";
  }, tasks);
  await page.goto("/project_scheduler.html");
  await saved(page);
}

test("a retained orphaned series reference can be seen, cleared and undone after reload", async ({ page }, testInfo) => {
  await boot(page, [task("a", 0), task("b", 1, [unknown])]);
  await page.reload();
  const field = cell(page, "b");
  await expect(field).toHaveValue(marker);
  await expect(field).toHaveAccessibleDescription(/missing task/i);
  await field.focus();
  await field.press("Control+a");
  await field.press("Backspace");
  await field.blur();
  await saved(page);
  expect((await read(page))[1].predecessors).toEqual([]);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await saved(page);
  expect((await read(page))[1].predecessors).toEqual([unknown]);
  await expect(field).toHaveValue(marker);
  await page.locator('[data-wbs-cell="b:name"]').click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const detail = page.getByRole("dialog").getByPlaceholder("e.g. 1.2FS+1");
  await expect(detail).toHaveValue(marker);
  await testInfo.attach("missing-series", { body: await detail.screenshot(), contentType: "image/png" });
  await detail.fill("1FS");
  await detail.blur();
  await saved(page);
  expect((await read(page))[1].predecessors).toEqual([valid]);
});

test("editing another token cannot silently delete an unresolved occurrence", async ({ page }) => {
  await boot(page, [task("a", 0), task("b", 1, [valid, unknown])]);
  const field = cell(page, "b");
  const before = await field.inputValue();
  await field.fill(before.replace("1FS", "1FF"));
  await field.blur();
  await expect(field).toHaveAttribute("aria-invalid", "true");
  expect((await read(page))[1].predecessors).toEqual([valid, unknown]);
  await expect(field).toHaveValue("1FF, " + marker);
  await field.fill("1FF");
  await field.blur();
  await saved(page);
  await page.reload();
  await expect(field).toHaveValue("1FF");
  expect((await read(page))[1].predecessors).toEqual([{ ...valid, type: "FF" }]);
});

test("a specific occurrence can explicitly drop a missing series without changing its siblings", async ({ page }) => {
  const series = { ...task("r", 1, [unknown]), recurrence: { frequency: "daily", interval: 1, endDate: "2027-04-06" } };
  await boot(page, [task("a", 0), series]);
  await page.locator('[data-series-id="r"][data-occurrence-date="2027-04-05"]').click();
  const editor = page.locator('[data-recurrence-editor="occurrence"]');
  const field = editor.getByLabel("This occurrence’s predecessors", { exact: true });
  await expect(field).toHaveValue(marker);
  await field.fill("");
  await editor.getByRole("button", { name: "Save occurrence", exact: true }).click();
  await saved(page);
  const stored = (await read(page))[1];
  expect(stored.predecessors).toEqual([unknown]);
  expect(stored.occurrenceOverrides).toEqual({ "2027-04-05": { predecessors: [] } });
  await page.reload();
  await page.locator('[data-series-id="r"][data-occurrence-date="2027-04-06"]').click();
  await expect(field).toHaveValue(marker);
});
