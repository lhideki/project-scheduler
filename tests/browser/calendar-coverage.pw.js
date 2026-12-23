import { test, expect } from "@playwright/test";

test("the calendar uses the scheduler's holidays before and after the project window", async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date("2026-12-22T12:00:00Z"));
  await page.addInitScript(() => {
    const task = { parentId: null, duration: 1, predecessors: [], progress: 0 };
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [
        { ...task, id: "a", name: "Start", order: 0, startDate: "2030-01-07" },
        { ...task, id: "b", name: "Launch", order: 1, startDate: "2038-01-01" },
      ],
      resources: [], sprints: [], levelingOn: false,
      calendarExceptions: [
        { date: "2027-01-01", type: "workday", name: "Opening" },
        { date: "2027-01-11", type: "holiday", name: "Duplicate holiday" },
        { date: "2038-01-01", type: "workday", name: "Launch" },
      ],
    }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  const button = name => page.getByRole("button", { name, exact: true });
  const start = page.locator('[data-wbs-cell="b:startDate"]');
  await button("Run auto-scheduling").click();
  await expect(start).toHaveValue("2038-01-01");
  await page.getByRole("button", { name: /^Calendar/ }).click();
  const rows = page.getByRole("row").filter({ has: page.locator('input[type="date"]') });
  await expect(rows).toHaveCount(3);
  await expect(rows.first().getByRole("img")).toHaveCount(0);
  await expect(rows.last().getByRole("img")).toHaveCount(0);
  await expect(rows.nth(1).getByRole("img")).toHaveAccessibleName(/already a public holiday/);
  await expect(page.getByText("成人の日", { exact: true })).toBeVisible();
  await expect(page.getByText("元日", { exact: true })).toHaveCount(0);
  await testInfo.attach("calendar-holidays", { body: await page.screenshot(), contentType: "image/png" });

  await rows.last().getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: /^WBS/ }).click();
  await button("Run auto-scheduling").click();
  await expect(start).toHaveValue("2038-01-04");
});
