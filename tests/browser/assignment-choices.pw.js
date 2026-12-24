import { test, expect } from "@playwright/test";

const tasks = [
  { id: "a", name: "Hardware", startDate: "2027-04-05", duration: 3 },
  { id: "b", name: "Review", startDate: "2027-04-01", duration: 1 },
].map((task, order) => ({ ...task, order, parentId: null, progress: 0, predecessors: [] }));
const resources = [
  { id: "r1", name: "Alex", weeklyCapacity: 1, monthlyCapacity: 5 },
  { id: "r2", name: "Alex", weeklyCapacity: 5, monthlyCapacity: 20 },
];
const sprints = [
  { id: "s1", name: "Release", startDate: "2027-04-01", endDate: "2027-04-07", order: 0 },
  { id: "s2", name: "Release", startDate: "2027-04-12", endDate: "2027-04-16", order: 1 },
];
const labels = ["#1 · Alex (1 d/wk, 5 d/mo)", "#2 · Alex (5 d/wk, 20 d/mo)"];
const button = (root, name) => root.getByRole("button", { name, exact: true });
const cell = (page, id, col) => page.locator(`[data-wbs-cell="${id}:${col}"]`);
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(data => {
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify(data);
    localStorage.pm_versions = "[]";
  }, { tasks, resources, sprints, levelingOn: true, calendarExceptions: [] });
  await page.goto("/project_scheduler.html");
  await saved(page);
});

async function plainText(input) {
  await input.focus();
  return input.evaluate(element => {
    const clipboardData = new DataTransfer();
    element.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return clipboardData.getData("text/plain");
  });
}

test("identical names show limits and complete dates before WBS selection, preserving original clipboard text and IDs", async ({ page }, testInfo) => {
  const person = cell(page, "a", "assignee");
  const sprint = cell(page, "b", "sprint");
  const bar = page.locator('[data-task-bar="a"]');
  await expect(person.locator("option")).toHaveText(["—", ...labels]);
  await person.selectOption({ label: labels[0] });
  await expect(bar).toHaveAccessibleName(/Apr 19, 2027.*#1 · Alex/);
  await person.selectOption({ label: labels[1] });
  await expect(bar).toHaveAccessibleName(/Apr 7, 2027.*#2 · Alex/);
  await expect(person).toHaveAttribute("title", labels[1]);
  await sprint.click();
  await expect(page.getByRole("checkbox", { name: /#1 · Release.*2027-04-01.*2027-04-07/ })).toBeVisible();
  await page.getByRole("checkbox", { name: /#2 · Release.*2027-04-12.*2027-04-16/ }).check();
  await expect(sprint).toHaveText("#2 · Release");
  await saved(page);
  await testInfo.attach("assignment-choices.png", { body: await page.screenshot(), contentType: "image/png" });
  await cell(page, "a", "name").click();
  await button(page, "Run auto-scheduling").click();
  await expect(cell(page, "b", "startDate")).toHaveValue("2027-04-12");
  await saved(page);
  await page.reload();
  await expect(person).toHaveValue("r2");
  await expect(sprint).toHaveText("#2 · Release");
  expect(await plainText(person)).toBe("Alex");
  expect(await plainText(sprint)).toBe("Release");
  const stored = await page.evaluate(() => JSON.parse(localStorage.pm_project));
  expect(stored.resources).toEqual(resources);
  expect(stored.sprints).toEqual(sprints);
  expect(stored.tasks[1].sprintIds).toEqual(["s2"]);
});

test("assignee and sprint labels agree in details and workload, and react to renaming", async ({ page }) => {
  await cell(page, "a", "name").click();
  await button(page, "Details").click();
  const dialog = page.getByRole("dialog");
  const assignee = dialog.getByRole("combobox", { name: "Assignee" });
  await expect(assignee.locator("option")).toHaveText(["Unassigned", ...labels]);
  await assignee.selectOption({ label: labels[1] });
  await dialog.getByRole("checkbox", { name: /#1 · Release.*2027-04-01/ }).check();
  await page.keyboard.press("Escape");
  await expect(cell(page, "a", "assignee")).toHaveValue("r2");
  await expect(cell(page, "a", "sprint")).toHaveText("#1 · Release");
  await button(page, "Resources").click();
  const workload = page.getByRole("combobox", { name: "Assignee", exact: true });
  await expect(workload.locator("option")).toHaveText(labels);
  await workload.selectOption({ label: labels[1] });
  await page.getByRole("table").getByRole("textbox").first().fill("Jordan");
  await expect(workload.locator("option")).toHaveText(["Jordan", "Alex"]);
  await expect(workload).toHaveValue("r2");
  await button(page, "WBS / Gantt").click();
  await expect(cell(page, "a", "assignee")).toHaveValue("r2");
  await expect(cell(page, "a", "assignee").locator("option:checked")).toHaveText("Alex");
});

test("a deletion confirmation identifies the same-named choice before any links are removed", async ({ page }, testInfo) => {
  await cell(page, "a", "assignee").selectOption("r2");
  await cell(page, "b", "sprint").click();
  await page.getByRole("checkbox", { name: /#2 · Release/ }).check();
  await saved(page);
  const read = () => page.evaluate(() => JSON.parse(localStorage.pm_project));
  const before = await read();
  for (const [tab, pattern] of [[/^Resources/, /#2 · Alex.*5 d\/wk/], [/^Sprints/, /#2 · Release.*2027-04-12/]]) {
    await page.getByRole("button", { name: tab }).first().click();
    const remove = button(page.getByRole("table"), "Delete").nth(1);
    await expect(remove).toHaveAccessibleDescription(pattern);
    await remove.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(pattern);
    await testInfo.attach("confirm-" + tab.source.slice(1) + ".png", { body: await page.screenshot(), contentType: "image/png" });
    await button(dialog, "Cancel").click();
    await saved(page);
    expect(await read()).toEqual(before);
  }
});
