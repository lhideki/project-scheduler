import { test, expect } from "@playwright/test";

test("decimal progress keeps a recorded start and survives paste, versioning and reload", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const task = { startDate: "2027-04-01", parentId: null, progress: 0, duration: 1, predecessors: [] };
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [
        { ...task, id: "a", name: "Design", order: 0, duration: 3 },
        { ...task, id: "b", name: "Build", order: 1, predecessors: [{ id: "a", type: "FS", lag: 0 }] },
        { ...task, id: "c", name: "Check", order: 2 },
        { ...task, id: "d", name: "Report", order: 3 },
      ],
      resources: [], sprints: [], levelingOn: false, calendarExceptions: [],
    }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  const progress = id => page.locator(`[data-wbs-cell="${id}:progress"]`);
  const button = name => page.getByRole("button", { name, exact: true });
  await progress("b").fill("0.4");
  await progress("b").press("Tab");
  await expect(progress("b")).toHaveValue("0.4");
  await progress("c").focus();
  await progress("c").evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "99.6%");
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expect(progress("c")).toHaveValue("99.6");
  await page.locator('[data-wbs-cell="d:name"]').click();
  await button("Details").click();
  const input = page.getByRole("dialog").locator('input[type="number"][max="100"]');
  await input.fill("8.96");
  await input.press("Tab");
  await expect(input).toHaveValue("8.96");
  await page.keyboard.press("Escape");
  await button("Run auto-scheduling").click();
  const start = page.locator('[data-wbs-cell="b:startDate"]');
  await expect(start).toHaveValue("2027-04-01");
  await button("Save version").click();
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const version = await page.evaluate(() => JSON.parse(localStorage.pm_versions)[0]);
  for (const rows of [version.tasks, version.rawTasks]) {
    expect(rows.map(t => t.progress)).toEqual([0, 0.4, 99.6, 8.96]);
  }
  await page.reload();
  await expect(start).toHaveValue("2027-04-01");
  await expect(progress("b")).toHaveValue("0.4");
  await expect(progress("c")).toHaveValue("99.6");
  await expect(progress("d")).toHaveValue("8.96");
  await progress("b").scrollIntoViewIfNeeded();
  await testInfo.attach("decimal-progress", { body: await page.screenshot(), contentType: "image/png" });
});
