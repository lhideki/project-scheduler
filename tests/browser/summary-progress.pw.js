import { test, expect } from "@playwright/test";

test("WBS, a copied row and a saved version keep started and unfinished summaries", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const task = { parentId: null, startDate: "2027-04-01", duration: 1, progress: 0, predecessors: [] };
    const recurrence = { frequency: "daily", interval: 1, endDate: "2027-04-02" };
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [
        { ...task, id: "g", name: "Parent", order: 0 },
        { ...task, id: "a", name: "In progress", parentId: "g", order: 1, progress: 99.6 },
        { ...task, id: "r", name: "Started", order: 2, recurrence, progress: 0.4 },
        { ...task, id: "p", name: "Almost", order: 3, recurrence, progress: 100,
          occurrenceOverrides: { "2027-04-02": { progress: 99 } } },
        { ...task, id: "t", name: "Target", order: 4 },
      ],
      resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
    }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  const row = id => page.locator(`[data-wbs-row-id="${id}"]`);
  const progress = id => page.locator(`[data-wbs-cell="${id}:progress"]`);
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await saved();
  await expect(row("g").locator("../..")).toContainText("99.6%");
  await expect(progress("r")).toHaveValue("0.4");
  await expect(progress("p")).toHaveValue("99.5");
  await click("Save version");
  await saved();
  await row("p").click();
  await click("Copy");
  await row("t").click();
  await click("Paste");
  await expect(progress("t")).toHaveValue("99.5");
  await saved();
  await page.reload();
  await saved();
  await expect(progress("t")).toHaveValue("99.5");
  const version = await page.evaluate(() => JSON.parse(localStorage.pm_versions)[0]);
  expect(version.tasks.map(t => t.progress)).toEqual([99.6, 99.6, 0.4, 99.5, 0]);
  expect(version.rawTasks.map(t => t.progress)).toEqual([0, 99.6, 0.4, 100, 0]);
  await testInfo.attach("summary-progress", { body: await page.screenshot(), contentType: "image/png" });
});
