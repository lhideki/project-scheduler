import { test, expect } from "@playwright/test";

for (const levelingOn of [false, true]) {
  test(`a day off preserves recorded starts and anchors SS lag on the actual date (leveling ${levelingOn})`, async ({ page }, testInfo) => {
    const task = (id, order, progress, startDate, extra = {}) => ({
      id, name: id, parentId: null, order, duration: 1, startDate, progress, predecessors: [], ...extra,
    });
    const dayOff = "2027-04-02";
    const plan = {
      schemaVersion: 1, exportedAt: "2027-04-01T03:00:00.000Z", levelingOn,
      tasks: [
        task("Started", 0, 35, dayOff, { duration: 2, assigneeId: "r" }),
        task("Successor", 1, 0, dayOff, { predecessors: [{ id: "Started", type: "SS", lag: 1 }] }),
        task("Done", 2, 100, "2027-04-03"),
        task("Unstarted", 3, 0, dayOff),
      ],
      sprints: [], versions: [], resources: [{ id: "r", name: "Test", weeklyCapacity: 5, monthlyCapacity: 20 }],
      calendarExceptions: [{ date: dayOff, type: "holiday", name: "Team day off" }],
    };
    await page.goto("/project_scheduler.html");
    await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
      name: "day-off.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    const run = page.getByRole("button", { name: "Run auto-scheduling", exact: true });
    const result = page.getByRole("region", { name: "Recalculation result" });
    const start = id => page.locator(`[data-wbs-cell="${id}:startDate"]`);
    async function checkStarts() {
      await expect(start("Started")).toHaveValue(dayOff);
      await expect(start("Successor")).toHaveValue("2027-04-05");
      await expect(start("Done")).toHaveValue("2027-04-03");
      await expect(start("Unstarted")).toHaveValue("2027-04-05");
    }
    await run.click();
    await checkStarts();
    await expect(result).toContainText("Tasks with changed start dates: 2");
    await testInfo.attach("recorded-starts.png", { body: await page.screenshot(), contentType: "image/png" });
    await run.click();
    await expect(result).toContainText("Tasks with changed start dates: 0");
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(start("Successor")).toHaveValue(dayOff);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await checkStarts();
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    await page.reload();
    await checkStarts();
  });
}
