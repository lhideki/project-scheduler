import { test, expect } from "@playwright/test";

const cell = (page, id, col) => page.locator(`[data-wbs-cell="${id}:${col}"]`);
const row = (page, id) => page.locator(`[data-wbs-row-id="${id}"]`).locator("../..");
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");

async function open(page) {
  await page.addInitScript(() => {
    if (localStorage.pm_project) return;
    const task = (id, order, extra) => ({
      id, name: "Task " + id, order, parentId: null, duration: 1, startDate: "2027-04-01", predecessors: [], ...extra,
    });
    localStorage.pm_project = JSON.stringify({
      tasks: [
        task("Group", 0), task("One", 0, { parentId: "Group" }), task("Two", 1, { parentId: "Group" }),
        task("Gate", 1, { milestone: true, duration: 0, milestoneMode: "fixed", fixedDate: "2027-04-15" }),
        task("Series", 2, { recurrence: { frequency: "daily", interval: 1, endDate: "2027-04-06" } }),
      ],
      sprints: [
        { id: "s1", name: "Alpha", startDate: "2027-04-01", endDate: "2027-04-06", order: 0 },
        { id: "s2", name: "Beta", startDate: "2027-04-07", endDate: "2027-04-12", order: 1 },
      ],
      resources: [], levelingOn: false,
    });
    localStorage.pm_versions = "[]";
  });
  await page.goto("/project_scheduler.html");
  await saved(page);
}

test("WBS names describe the current row, column and action, including after renumbering", async ({ page }, testInfo) => {
  await open(page);
  const group = row(page, "Group");
  const toggle = group.getByRole("button", { name: /WBS 1 Task Group/ });
  await expect(toggle).toHaveAccessibleName(/Collapse/);
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveAccessibleName(/Expand/);
  await expect(cell(page, "One", "name")).toHaveCount(0);
  await toggle.press("Space");
  const labels = {
    name: "Task name", startDate: "Start date", duration: "Effort (person-days)", assignee: "Assignee",
    progress: "Progress (%)", predecessors: "Predecessors",
  };
  for (const [column, label] of Object.entries(labels)) {
    await expect(cell(page, "One", column)).toHaveAccessibleName("WBS 1.1 " + label);
  }
  await expect(cell(page, "Gate", "startDate")).toHaveAccessibleName("WBS 2 Due date");
  await expect(cell(page, "Gate", "assignee")).toHaveAccessibleName("WBS 2 Milestone mode");
  await expect(cell(page, "Gate", "progress")).toHaveAccessibleName("WBS 2 Completed");
  await expect(cell(page, "Series", "progress")).toHaveAccessibleName("WBS 3 Average progress (%)");
  await testInfo.attach("wbs-accessible-names", { body: await row(page, "One").ariaSnapshot(), contentType: "text/plain" });
  await cell(page, "Two", "name").press("Tab");
  await expect(cell(page, "Two", "assignee")).toHaveAccessibleName("WBS 1.1.1 Assignee");
  await cell(page, "Two", "assignee").press("ArrowRight");
  await expect(cell(page, "Two", "sprint")).toBeFocused();
});

test("WBS sprint selection closes on Escape and when focus exits, without losing the checked items", async ({ page }) => {
  await open(page);
  const sprint = cell(page, "Two", "sprint");
  const alpha = page.getByRole("checkbox", { name: "Alpha" });
  const beta = page.getByRole("checkbox", { name: "Beta" });
  await sprint.press("Enter");
  await page.keyboard.press("Tab");
  await expect(alpha).toBeFocused();
  await page.keyboard.press("Space");
  await expect(alpha).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(sprint).toBeFocused();
  await expect(sprint).toHaveAttribute("aria-expanded", "false");
  await expect(alpha).toHaveCount(0);
  await expect(sprint).toHaveAccessibleName("WBS 1.2 Sprint Alpha");
  await page.keyboard.press("Space");
  await expect(sprint).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Tab");
  await expect(alpha).toBeChecked();
  await page.keyboard.press("Tab");
  await expect(beta).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(cell(page, "Two", "progress")).toBeFocused();
  await expect(beta).toHaveCount(0);
  await sprint.click();
  await row(page, "Two").getByText("Beta", { exact: true }).click();
  await expect(beta).toBeChecked();
  await sprint.press("ArrowRight");
  await expect(beta).toHaveCount(0);
  await saved(page);
  await page.reload();
  await saved(page);
  await expect(sprint).toHaveAccessibleName("WBS 1.2 Sprint Alpha, Beta");
});
