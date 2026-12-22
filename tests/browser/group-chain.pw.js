import { test, expect } from "@playwright/test";

for (const levelingOn of [false, true]) {
  test(`a 14-phase dependency chain reaches its final date on the first run (leveling ${levelingOn})`, async ({ page }) => {
    const tasks = Array.from({ length: 14 }, (_, i) => [
      {
        id: "g" + i, name: "Phase " + (i + 1), order: 2 * i, parentId: null, duration: 0,
        predecessors: i ? [{ id: "g" + (i - 1), type: "FS", lag: 0 }] : [],
      },
      {
        id: "t" + i, name: "Work " + (i + 1), order: 2 * i + 1, parentId: "g" + i,
        startDate: i ? "2027-06-01" : "2027-04-01", duration: 1, progress: 0, predecessors: [],
      },
    ]).flat();
    const plan = {
      schemaVersion: 1, exportedAt: "2027-04-01T03:00:00.000Z", levelingOn, tasks,
      resources: [], sprints: [], versions: [], calendarExceptions: [],
    };
    const run = page.getByRole("button", { name: "Run auto-scheduling", exact: true });
    const last = page.locator('[data-wbs-cell="t13:startDate"]');
    await page.goto("/project_scheduler.html");
    await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
      name: "phases.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    await expect(last).toHaveValue("2027-06-01");
    await run.click();
    await expect(page.locator('[data-wbs-cell="t12:startDate"]')).toHaveValue("2027-04-19");
    await expect(last).toHaveValue("2027-04-20");
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    await page.reload();
    await expect(last).toHaveValue("2027-04-20");
    await run.click();
    await expect(page.getByRole("region", { name: "Recalculation result" })).toContainText("Tasks with changed start dates: 0");
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("pm_project")).tasks);
    expect(stored.find(t => t.id === "g13").predecessors).toEqual(tasks[26].predecessors);
  });
}
