import { test, expect } from "@playwright/test";

const task = {
  id: "review", name: "Review", parentId: null, order: 0, duration: 2, startDate: "2027-04-12",
  assigneeId: "old-resource", sprintIds: ["old-sprint", "later"], notes: "Keep me",
};
const plan = {
  schemaVersion: 1, exportedAt: "2027-04-01T00:00:00.000Z", tasks: [task],
  resources: [{ id: "r1", name: "Analyst", weeklyCapacity: 5, monthlyCapacity: 20 }],
  sprints: [{ id: "later", name: "Later", order: 0, startDate: "2027-04-12", endDate: "2027-04-16" }],
  calendarExceptions: [], levelingOn: false, versions: [],
};
const button = (root, name) => root.getByRole("button", { name, exact: true });
const cell = (page, column) => page.locator('[data-wbs-cell="review:' + column + '"]');
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const read = async page => {
  await saved(page);
  return page.evaluate(() => JSON.parse(localStorage.pm_project).tasks[0]);
};

async function open(page, data) {
  await page.goto("/project_scheduler.html");
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
    name: "review.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
  });
  await button(page.getByRole("dialog"), "Import").click();
  expect(await read(page)).toEqual(data.tasks[0]);
  await page.reload();
  expect(await read(page)).toEqual(data.tasks[0]);
}

test("WBS shows missing IDs after reload and repairs only the selected links with Undo and Redo", async ({ page }, testInfo) => {
  await open(page, plan);
  const assignee = cell(page, "assignee"), sprint = cell(page, "sprint");
  await expect(assignee).toHaveValue("old-resource");
  await expect(assignee.locator("option:checked")).toHaveText("Missing (old-resource)");
  await expect(sprint).toHaveText("Missing (old-sprint), Later");
  const bar = page.locator('[data-task-bar="review"]');
  await expect(bar).toHaveAccessibleName(/Missing \(old-resource\).*Missing \(old-sprint\).*Later/);
  await button(page, "Save version").click();
  await saved(page);
  const history = () => page.evaluate(() => JSON.parse(localStorage.pm_versions));
  const original = await history();
  expect(original[0].rawTasks).toEqual([task]);
  await sprint.click();
  const remove = button(page, "Remove missing sprint (old-sprint)");
  await expect(remove).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Later", exact: true })).toBeChecked();
  await testInfo.attach("missing-links", { body: await page.screenshot(), contentType: "image/png" });
  await remove.press("Enter");
  await expect(sprint).toBeFocused();
  await expect(sprint).toHaveText("Later");
  expect(await read(page)).toEqual({ ...task, sprintIds: ["later"] });
  await assignee.selectOption("");
  const fixed = { ...task, assigneeId: null, sprintIds: ["later"] };
  expect(await read(page)).toEqual(fixed);
  await button(page, "Undo").click();
  await expect(assignee).toHaveValue("old-resource");
  await button(page, "Undo").click();
  expect(await read(page)).toEqual(task);
  await button(page, "Redo").click();
  await button(page, "Redo").click();
  expect(await read(page)).toEqual(fixed);
  await page.reload();
  await expect(assignee).toHaveValue("");
  await expect(bar).not.toHaveAccessibleName(/Missing/);
  expect(await history()).toEqual(original);
  await expect(sprint).toHaveText("Later");
  expect(await read(page)).toEqual(fixed);
});

test("details can clear individual missing assignments even when both catalogs are empty", async ({ page }) => {
  const original = { ...task, sprintIds: ["gone-1", "gone-2", "gone-1"] };
  await open(page, { ...plan, tasks: [original], resources: [], sprints: [] });
  await cell(page, "name").click();
  await button(page, "Details").click();
  const dialog = page.getByRole("dialog");
  const assignee = dialog.getByRole("combobox", { name: "Assignee" });
  await expect(assignee).toHaveValue("old-resource");
  await button(dialog, "Remove missing sprint (gone-1)").click();
  await expect(dialog.getByRole("group", { name: "Sprints (multiple allowed)", exact: true })).toBeFocused();
  expect(await read(page)).toEqual({ ...original, sprintIds: ["gone-2"] });
  await assignee.selectOption("");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  const sprint = cell(page, "sprint");
  await expect(sprint).toHaveText("Missing (gone-2)");
  await sprint.click();
  await button(page, "Remove missing sprint (gone-2)").click();
  await expect(sprint).toHaveText("—");
  expect(await read(page)).toEqual({ ...original, sprintIds: [], assigneeId: null });
});

test("choosing an available replacement keeps unrelated missing references intact", async ({ page }) => {
  await open(page, plan);
  const sprint = cell(page, "sprint");
  await cell(page, "assignee").selectOption("r1");
  await sprint.click();
  await page.getByRole("checkbox", { name: "Later", exact: true }).uncheck();
  await expect(sprint).toHaveText("Missing (old-sprint)");
  expect(await read(page)).toEqual({ ...task, assigneeId: "r1", sprintIds: ["old-sprint"] });
});
