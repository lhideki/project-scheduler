import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const plan = {
  schemaVersion: 1, exportedAt: "2027-04-01T01:00:00.000Z",
  tasks: [
    { id: "start", name: "Start", parentId: null, order: 0, startDate: "2027-04-01", duration: 1 },
    { id: "build", name: "Build", parentId: null, order: 1, startDate: "2027-04-01", duration: 1, sprintId: "later" },
  ],
  sprints: [{ id: "later", name: "Second sprint", order: 0, startDate: "2027-04-12", endDate: "2027-04-16" }],
  resources: [], calendarExceptions: [], versions: [], levelingOn: false,
};
const cell = (page, col) => page.locator('[data-wbs-cell="build:' + col + '"]');
const button = (page, name) => page.getByRole("button", { name, exact: true });
const warning = page => page.getByRole("status", { name: "Imported with issues to review" });
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const current = page => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks[1]);
const file = () => ({ name: "legacy.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)) });

test("a legacy sprint warning identifies the task and lets the user make the assignment explicit", async ({ page }, testInfo) => {
  await page.goto("/project_scheduler.html");
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles(file());
  await button(page.getByRole("dialog"), "Import").click();
  await expect(warning(page)).toContainText("tasks[1].sprintId");
  await expect(warning(page)).toContainText("Build");
  await expect(warning(page)).toContainText("later");
  await expect(warning(page)).toContainText("sprintIds");
  await saved(page);
  expect(await current(page)).toMatchObject({ sprintId: "later" });
  expect(await current(page)).not.toHaveProperty("sprintIds");
  await testInfo.attach("legacy-sprint-notice", { body: await page.screenshot(), contentType: "image/png" });
  await cell(page, "sprint").click();
  await page.getByRole("checkbox", { name: "Second sprint", exact: true }).check();
  await button(page, "Run auto-scheduling").click();
  await expect(cell(page, "startDate")).toHaveValue("2027-04-12");
  await saved(page);
  await page.reload();
  await saved(page);
  expect((await current(page)).sprintIds).toEqual(["later"]);
  await expect(cell(page, "startDate")).toHaveValue("2027-04-12");
});

test("an earlier edit downloaded after a failed save keeps the sprint field and its original schedule", async ({ page }) => {
  await page.goto("/project_scheduler.html");
  await saved(page);
  const original = await page.evaluate(() => localStorage.pm_project);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === "pm_project") throw new DOMException("Simulated quota", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles(file());
  await button(page.getByRole("dialog"), "Import").click();
  await cell(page, "name").fill("Edited build");
  await button(page, "Save version").click();
  await expect(page.getByTestId("save-status")).toHaveText("Could not save");
  async function download(trigger) {
    const event = page.waitForEvent("download");
    await trigger.click();
    return JSON.parse(await readFile(await (await event).path(), "utf8"));
  }
  const before = await download(button(page, "Back up as JSON"));
  page.on("dialog", dialog => dialog.accept());
  await page.reload();
  await saved(page);
  const after = await download(button(page.getByTestId("reload-backup"), "Download earlier edits as JSON"));
  expect(after.tasks).toEqual(before.tasks);
  expect(after.versions).toEqual(before.versions);
  expect(after.tasks).toEqual(after.versions[0].rawTasks);
  expect(after.tasks[1]).toMatchObject({ name: "Edited build", sprintId: "later" });
  expect(after.tasks[1]).not.toHaveProperty("sprintIds");
  expect(after.versions[0].tasks[1].schedFinish).toBe("2027-04-01");
  expect(await page.evaluate(() => localStorage.pm_project)).toBe(original);
});

test("a linked JSON reports the legacy field without changing the source or the local plan", async ({ page }) => {
  await page.addInitScript(() => {
    window.showOpenFilePicker = undefined;
    localStorage.pm_project = JSON.stringify({ tasks: [], resources: [], sprints: [], calendarExceptions: [] });
  });
  await page.goto("/project_scheduler.html?schedule=legacy");
  await expect(button(page, "Select JSON")).toBeVisible();
  await page.locator('input[aria-label="Linked JSON file"]').setInputFiles(file());
  await expect(warning(page)).toContainText("tasks[1].sprintId");
  await expect(cell(page, "sprint")).toHaveText("—");
  await expect(cell(page, "startDate")).toHaveValue("2027-04-01");
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_project).tasks)).toEqual([]);
});
