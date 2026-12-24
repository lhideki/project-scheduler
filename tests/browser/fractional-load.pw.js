import { test, expect } from "@playwright/test";

for (const leveling of [false, true]) {
  test(`weekly and partial loads keep fractions smaller than 0.01 with leveling ${leveling ? "on" : "off"}`, async ({ page }, testInfo) => {
    const duration = leveling ? 1.01 : 1.005;
    const capacity = leveling ? 1.004 : 1;
    await page.addInitScript(({ duration, capacity, leveling }) => {
      localStorage.setItem("pm_project", JSON.stringify({
        tasks: [{
          id: "small", name: "Design", order: 0, parentId: null, startDate: "2027-01-04",
          duration, progress: 0, predecessors: [], assigneeId: "a",
        }],
        resources: [{ id: "a", name: "Alex", weeklyCapacity: capacity, monthlyCapacity: 0 }],
        sprints: [], calendarExceptions: [], levelingOn: leveling,
      }));
      localStorage.setItem("pm_versions", "[]");
    }, { duration, capacity, leveling });
    await page.goto("/project_scheduler.html");
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    const stored = () => page.evaluate(() => localStorage.getItem("pm_project"));
    const original = await stored();
    expect(JSON.parse(original).tasks[0].duration).toBe(duration);
    const bar = page.locator('[data-task-bar="small"]');
    if (leveling) {
      await expect(bar).toHaveAccessibleName(/Jan 12, 2027.*Jan 5 \(0\.004 person-days\)/);
      await bar.focus();
      await expect(page.getByText("Partially allocated: Jan 5 (0.004 person-days)", { exact: true })).toBeVisible();
      await testInfo.attach("gantt-partial", { body: await page.screenshot(), contentType: "image/png" });
    }
    await page.getByRole("button", { name: "Resources", exact: true }).click();
    const bars = page.locator(".recharts-bar-rectangle path");
    const expected = leveling ? ["1.004", "0.006"] : ["1.005"];
    await expect(bars).toHaveCount(expected.length);
    await expect(bars.first()).toHaveAttribute("fill", leveling ? "#6366F1" : "#DC2626");
    const chart = page.locator(".recharts-wrapper");
    const tooltip = chart.locator(".recharts-tooltip-wrapper");
    // Point to the week, including when its bar is less than one pixel tall.
    const bounds = await chart.boundingBox();
    for (const [i, days] of expected.entries()) {
      await page.mouse.move(bounds.x + bounds.width * (i + 0.5) / expected.length, bounds.y + bounds.height / 2);
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText(days + " person-days");
      await testInfo.attach("week-" + i, { body: await chart.screenshot(), contentType: "image/png" });
    }
    expect(await stored()).toBe(original);
  });
}

test("an imported fraction near a whole day does not hide a fixed occurrence capacity conflict", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const fields = { parentId: null, startDate: "2027-04-01", progress: 0, predecessors: [], assigneeId: "r" };
    localStorage.pm_project = JSON.stringify({
      tasks: [
        { ...fields, id: "work", name: "Work", order: 0, duration: 1.000000001 },
        { ...fields, id: "meeting", name: "Meeting", order: 1, duration: 0.25,
          recurrence: { frequency: "daily", interval: 1, endDate: "2027-04-01" } },
        { ...fields, id: "small", name: "Remainder", order: 2, startDate: "2027-04-06", duration: 1e-10 },
      ],
      resources: [{ id: "r", name: "Team", weeklyCapacity: 1, monthlyCapacity: 0 }],
      sprints: [], calendarExceptions: [], levelingOn: false,
    });
    localStorage.pm_versions = "[]";
  });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const warning = page.getByTestId("level-warning-banner");
  await expect(warning).toContainText("Meeting");
  await expect(warning).toContainText("exceeds resource capacity");
  await page.getByRole("button", { name: "Resources", exact: true }).click();
  const chart = page.locator(".recharts-wrapper");
  const bars = chart.locator(".recharts-bar-rectangle path");
  await expect(bars).toHaveCount(2);
  await expect(bars.first()).toHaveAttribute("fill", "#DC2626");
  const bounds = await chart.boundingBox();
  for (const [i, days] of ["1.25", "1e-10"].entries()) {
    await page.mouse.move(bounds.x + bounds.width * (i + 0.5) / 2, bounds.y + bounds.height / 2);
    await expect(chart.locator(".recharts-tooltip-wrapper")).toContainText(days + " person-days");
    if (!i) await testInfo.attach("whole-day-load", { body: await page.screenshot(), contentType: "image/png" });
  }
  const stored = await page.evaluate(() => JSON.parse(localStorage.pm_project).tasks.map(t => t.duration));
  expect(stored).toEqual([1.000000001, 0.25, 1e-10]);
});
