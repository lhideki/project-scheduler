import { test, expect } from "@playwright/test";

const task = (id, order, progress) => ({
  id, order, name: "Task " + id, parentId: null, duration: 1, startDate: "2027-04-01",
  progress, sprintIds: ["future"], predecessors: [],
});

for (const levelingOn of [false, true]) {
  test(`a future sprint leaves started and completed tasks in place (leveling ${levelingOn})`, async ({ page }) => {
    const plan = {
      schemaVersion: 1, exportedAt: "2027-04-01T03:00:00.000Z", levelingOn,
      tasks: [
        { ...task("a", 0, 35), duration: 2 },
        { ...task("b", 1, 0), sprintIds: [], predecessors: [{ id: "a", type: "FS", lag: 0 }] },
        task("c", 2, 100), task("d", 3, 0),
      ],
      sprints: [{ id: "future", name: "Future", order: 0, startDate: "2027-04-12", endDate: "2027-04-16" }],
      resources: [], versions: [], calendarExceptions: [],
    };
    const start = id => page.locator(`[data-wbs-cell="${id}:startDate"]`);
    const button = name => page.getByRole("button", { name, exact: true });
    const conflicts = button("2 tasks conflict with sprint periods (click for details)");
    const result = page.getByRole("region", { name: "Recalculation result" });
    await page.goto("/project_scheduler.html");
    await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
      name: "future-sprint.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    await expect(conflicts).toBeVisible();
    await button("Run auto-scheduling").click();
    await expect(result).toContainText("Tasks with changed start dates: 2");
    await expect(result).toContainText("Unresolved issues: 2");
    await expect(start("a")).toHaveValue("2027-04-01");
    await expect(start("b")).toHaveValue("2027-04-05");
    await expect(start("c")).toHaveValue("2027-04-01");
    await expect(start("d")).toHaveValue("2027-04-12");
    await conflicts.click();
    await expect(page.getByRole("dialog")).toContainText("Task a");
    await expect(page.getByRole("dialog")).toContainText("Task c");
    await page.keyboard.press("Escape");
    await button("Run auto-scheduling").click();
    await expect(result).toContainText("Tasks with changed start dates: 0");
    await button("Undo").click();
    await expect(start("b")).toHaveValue("2027-04-01");
    await expect(start("d")).toHaveValue("2027-04-01");
    await button("Redo").click();
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    await page.reload();
    await expect(start("a")).toHaveValue("2027-04-01");
    await expect(start("b")).toHaveValue("2027-04-05");
    await expect(start("c")).toHaveValue("2027-04-01");
    await expect(conflicts).toBeVisible();
  });
}
