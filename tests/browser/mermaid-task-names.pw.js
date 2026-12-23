import { test, expect } from "@playwright/test";

test("Mermaid copy keeps task labels separate from chart directives", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    const tasks = ["Title change", "Ganttチャート", "5% gate", "Issue #68; review", "2027-04-01"].map((name, order) => ({
      id: "a" + order, parentId: null, order, name, startDate: "2027-04-01", duration: 2,
    }));
    localStorage.setItem("pm_project", JSON.stringify({ tasks, resources: [], sprints: [], calendarExceptions: [], levelingOn: false }));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async value => { window.copied = value; } } });
  });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const before = await page.evaluate(() => localStorage.pm_project);
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: "Copy as Mermaid", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBeTruthy();
  const output = await page.evaluate(() => window.copied);
  expect(output.match(/^\s*title\s/gim)).toHaveLength(1);
  expect(output.split("\n").slice(-5).map(line => line.split(" :")[0].trim())).toEqual([
    "#84;itle change", "#71;anttチャート", "#53;% gate", "Issue #35;68; review", "#50;027-04-01",
  ]);
  expect(await page.evaluate(() => localStorage.pm_project)).toBe(before);
  await testInfo.attach("task-labels.mmd", { body: output, contentType: "text/plain" });
  await testInfo.attach("task-labels", { body: await page.screenshot(), contentType: "image/png" });
});
