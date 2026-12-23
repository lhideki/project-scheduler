import { test, expect } from "@playwright/test";

for (const [end, ticks] of [
  ["2032-03-01", ["2027-03-01", "2032-03-01"]],
  ["2027-03-08", ["03-01", "03-08"]],
]) {
  test(`weekly workload identifies each Monday through ${end}`, async ({ page }, testInfo) => {
    const mondays = ["2027-03-01", end];
    await page.addInitScript(dates => {
      localStorage.setItem("pm_project", JSON.stringify({
        tasks: dates.map((startDate, order) => ({
          id: "t" + order, name: "Task " + order, order, parentId: null, startDate,
          duration: order === 0 ? 1 : 1.005, progress: 0, predecessors: [], assigneeId: "a",
        })),
        resources: [{ id: "a", name: "Alex", weeklyCapacity: 1, monthlyCapacity: 0 }],
        sprints: [], calendarExceptions: [], levelingOn: false,
      }));
      localStorage.setItem("pm_versions", "[]");
    }, mondays);
    await page.goto("/project_scheduler.html");
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    await page.getByRole("button", { name: "Resources", exact: true }).click();
    const chart = page.locator(".recharts-wrapper");
    await expect(chart.locator(".recharts-xAxis-tick-labels text")).toHaveText(ticks);
    const bars = chart.locator(".recharts-bar-rectangle path");
    await expect(bars).toHaveCount(2);
    const tooltip = chart.locator(".recharts-tooltip-wrapper");
    const bounds = await chart.boundingBox();
    for (const [i, date] of mondays.entries()) {
      await expect(bars.nth(i)).toHaveAttribute("fill", i === 0 ? "#6366F1" : "#DC2626");
      await page.mouse.move(bounds.x + bounds.width * (i + 0.5) / 2, bounds.y + bounds.height / 2);
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText("Week: " + date);
      await expect(tooltip).toContainText((i === 0 ? "1" : "1.005") + " person-days");
      await testInfo.attach("workload-" + date, { body: await chart.screenshot(), contentType: "image/png" });
    }
  });
}
