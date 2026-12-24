import { test, expect } from "@playwright/test";

const name = (page, id) => page.locator('[data-wbs-cell="' + id + ':name"]');
const row = (page, id) => page.locator('[data-wbs-row-id="' + id + '"]');
const barLabel = page => page.locator("svg text").filter({ hasText: /^Gate/ });
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const fold = (page, id) => name(page, id).locator("..").locator("button").first().click();

async function open(page, grouped = false) {
  await page.addInitScript(grouped => {
    if (localStorage.pm_project) return;
    const task = { parentId: null, order: 0, startDate: "2027-04-01", duration: 5, progress: 50, predecessors: [] };
    localStorage.pm_project = JSON.stringify({
      tasks: [
        { ...task, id: "gate", name: "Gate", milestone: true, milestoneMode: "fixed", fixedDate: "2027-04-30",
          startDate: "2027-04-30", duration: 0, progress: 100 },
        { ...task, id: "work", name: "Delivery", order: 1, parentId: grouped ? "gate" : null },
        { ...task, id: "control", name: "Control", order: 2 },
        { ...task, id: "child", name: "Same duration and progress", parentId: "control" },
      ],
      resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
    });
    localStorage.pm_versions = "[]";
  }, grouped);
  await page.goto("/project_scheduler.html");
  await saved(page);
}

test("a milestone with a child shows the same summary range in the live chart and in a saved baseline", async ({ page }, testInfo) => {
  await open(page);
  await expect(barLabel(page)).toHaveText("Gate (fixed Apr 30, 2027)");
  await name(page, "work").press("Tab");
  await expect(row(page, "work")).toHaveText("1.1");
  await expect(row(page, "gate").locator("../..")).toContainText("50%");
  await expect(barLabel(page)).toHaveText("Gate");
  const summary = barLabel(page).locator("..").locator('path[stroke-width="3"]');
  await expect(summary).toBeVisible();
  await row(page, "gate").click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Gate", exact: true });
  await expect(dialog).toContainText("Progress — average of child tasks (read-only)");
  await expect(dialog).toContainText("50%");
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await saved(page);
  const version = await page.evaluate(() => JSON.parse(localStorage.pm_versions)[0]);
  expect(version.tasks[0]).toMatchObject({ hasChildren: true, schedStart: "2027-04-01", schedFinish: "2027-04-07", progress: 50 });
  expect(version.rawTasks[0]).toMatchObject({ milestone: true, fixedDate: "2027-04-30", progress: 100 });
  await page.getByRole("combobox", { name: /same project by task ID/ }).selectOption(version.id);
  const baseline = page.locator('path[data-baseline-task="gate"]');
  await expect(baseline).toBeVisible();
  // Compare the date endpoints without the different live and baseline stroke widths.
  const span = bar => bar.evaluate(path => [path.getPointAtLength(0).x, path.getPointAtLength(path.getTotalLength()).x]);
  expect(await span(baseline)).toEqual(await span(summary));
  await testInfo.attach("milestone-parent", { body: await page.screenshot(), contentType: "image/png" });
  await name(page, "work").press("Shift+Tab");
  await expect(barLabel(page)).toHaveText("Gate (fixed Apr 30, 2027)");
  await expect(baseline).toBeVisible();
  await expect(page.locator('[data-wbs-cell="gate:progress"]')).toBeChecked();
  await saved(page);
  await page.reload();
  await expect(page.locator('[data-wbs-cell="gate:startDate"]')).toHaveValue("2027-04-30");
});

test("the progress line uses the full group span even if a saved parent was once a milestone", async ({ page }) => {
  await open(page, true);
  await fold(page, "gate");
  await fold(page, "control");
  const points = page.locator('circle[fill="#EAB308"]');
  await expect(points).toHaveCount(2);
  const xs = await points.evaluateAll(nodes => nodes.map(node => Number(node.getAttribute("cx"))));
  expect(xs[0]).toBe(xs[1]);
});
