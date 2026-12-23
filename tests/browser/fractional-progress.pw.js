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

async function openProgress(page, progress) {
  await page.addInitScript(progress => {
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify({
      tasks: [{ id: "a", name: "Design", order: 0, parentId: null, startDate: "2027-04-01", duration: 1, progress, predecessors: [] }],
      resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
    });
    localStorage.pm_versions = "[]";
  }, progress);
  await page.goto("/project_scheduler.html");
  const button = name => page.getByRole("button", { name, exact: true });
  const cell = page.locator('[data-wbs-cell="a:progress"]');
  await expect(cell).toHaveValue(String(progress));
  await page.locator('[data-wbs-cell="a:name"]').click();
  await button("Details").click();
  const dialog = page.getByRole("dialog");
  const slider = dialog.getByRole("slider");
  const numeric = dialog.locator('input[type="number"][max="100"]');
  return { button, cell, slider, numeric };
}

test("End can complete a task close to 100% and Undo restores the exact progress", async ({ page }, testInfo) => {
  const { button, cell, slider, numeric } = await openProgress(page, 99.6);
  await slider.press("End");
  await expect(numeric).toHaveValue("100");
  await page.keyboard.press("Escape");
  await button("Undo").click();
  await expect(cell).toHaveValue("99.6");
  await button("Redo").click();
  await expect(cell).toHaveValue("100");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await page.reload();
  await expect(cell).toHaveValue("100");
  await testInfo.attach("completed-progress", { body: await page.screenshot(), contentType: "image/png" });
});

test("the slider keeps exact progress when opened and can return to zero by pointer or Home", async ({ page }, testInfo) => {
  const { slider, numeric } = await openProgress(page, 0.4);
  const { x, y, width, height } = await slider.boundingBox();
  // At 0.4% the thumb already covers most pixels at the left end.
  // Test the actual endpoint and a drag past it as separate gestures.
  await slider.click({ position: { x: 0, y: height / 2 } });
  await expect(numeric).toHaveValue("0");
  await numeric.fill("0.4");
  await expect(slider).toHaveValue("0.4");
  await page.mouse.move(x + height / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x - width / 8, y + height / 2);
  await page.mouse.up();
  await expect(numeric).toHaveValue("0");
  await numeric.fill("0.4");
  await slider.press("Home");
  await expect(numeric).toHaveValue("0");
  await expect(slider).toHaveAccessibleName("Progress");
  await expect(numeric).toHaveAccessibleName("Progress");
  await numeric.fill("8.96");
  await numeric.press("Tab");
  await expect(slider).toHaveValue("8.96");
  await expect(slider).toHaveAttribute("aria-valuetext", "8.96%");
  await expect(numeric).toHaveAttribute("aria-valuetext", "8.96%");
  await testInfo.attach("exact-progress", { body: await page.screenshot(), contentType: "image/png" });
  await slider.press("ArrowRight");
  await expect(numeric).toHaveValue("10");
  await slider.press("ArrowRight");
  await expect(numeric).toHaveValue("15");
  await numeric.fill("8.96");
  await slider.press("ArrowLeft");
  await expect(numeric).toHaveValue("5");
});
