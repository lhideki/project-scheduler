import { test, expect } from "@playwright/test";

test("Copy as Mermaid includes the last scheduled day and preserves zero-day milestones", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const task = { parentId: null, startDate: "2027-04-01", duration: 1, progress: 0, predecessors: [] };
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [
        { ...task, id: "a", order: 0, name: "One day" },
        { ...task, id: "b", order: 1, name: "Two days", duration: 2 },
        { ...task, id: "m", order: 2, name: "Gate", milestone: true, milestoneMode: "fixed",
          startDate: "2027-04-07", fixedDate: "2027-04-07", duration: 0 },
      ],
      resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
    }));
    localStorage.setItem("pm_versions", "[]");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true, value: { writeText: async text => { window.__mermaid = text; } },
    });
  });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const before = await page.evaluate(() => localStorage.pm_project);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Copy as Mermaid", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__mermaid)).toBeTruthy();
  const output = await page.evaluate(() => window.__mermaid);
  expect(output).toContain("dateFormat YYYY-MM-DD\n    inclusiveEndDates\n");
  expect(output).toContain("t1, 2027-04-01, 2027-04-01");
  expect(output).toContain("t2, 2027-04-01, 2027-04-02");
  expect(output).toContain("t3, 2027-04-07, 0d");
  expect(await page.evaluate(() => localStorage.pm_project)).toBe(before);
  await testInfo.attach("schedule.mmd", { body: output, contentType: "text/plain" });
  await testInfo.attach("gantt", { body: await page.screenshot(), contentType: "image/png" });
});
