import { test, expect } from "@playwright/test";

test("wrapped controls leave a usable WBS in portrait and landscape", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const task = { id: "a", name: "Design", order: 0, parentId: null, duration: 1, startDate: "2027-02-01" };
    localStorage.setItem("pm_ui_locale", JSON.stringify("ja"));
    localStorage.setItem("pm_project", JSON.stringify({
      projectName: "Offline plan", tasks: [task], levelingOn: false,
      resources: [], sprints: [], calendarExceptions: [],
    }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("project-name")).toHaveText("Offline plan");
  const task = page.locator('[data-wbs-cell="a:name"]');
  for (const [width, height] of [[320, 568], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await task.scrollIntoViewIfNeeded();
    await expect(task).toBeInViewport({ ratio: 1 });
    await task.click();
    await task.fill("Design " + width);
    await task.press("Enter");
    await expect(page.getByTestId("save-status")).toHaveText("このブラウザに保存済み");
    await testInfo.attach("wbs-" + width, { body: await page.screenshot(), contentType: "image/png" });
  }
  await page.reload();
  await expect(task).toHaveValue("Design 568");
});
