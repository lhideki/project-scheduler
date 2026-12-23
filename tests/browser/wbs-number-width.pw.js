import { test, expect } from "@playwright/test";

test("unfocused WBS number cells show all digits at default widths and retain native editing", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const tasks = [[1.005, 8.96], [10.01, 99.99], [0.5, 100]].map(([duration, progress], order) => ({
      id: "t" + order, name: "Work " + order, order, duration, progress,
      startDate: "2027-04-01", parentId: null, predecessors: [],
    }));
    localStorage.setItem("pm_project", JSON.stringify({ tasks, resources: [], sprints: [], calendarExceptions: [] }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const cell = key => page.locator(`[data-wbs-cell="${key}"]`);
  await saved();
  const before = await page.evaluate(() => localStorage.pm_project);
  const fits = el => el.evaluate(input => input.scrollWidth <= input.clientWidth);
  for (const [key, value] of [["t0:duration", "1.005"], ["t0:progress", "8.96"], ["t1:duration", "10.01"], ["t1:progress", "99.99"]]) {
    const input = cell(key);
    await expect(input).toHaveAttribute("type", "number");
    await expect(input).toHaveValue(value);
    expect(await fits(input), key + " must fit when not editing").toBe(true);
    const width = await input.evaluate(el => el.clientWidth);
    await input.focus();
    expect(await input.evaluate(el => getComputedStyle(el).appearance)).toBe("auto");
    await input.blur();
    expect(await input.evaluate(el => el.clientWidth)).toBe(width);
    expect(await fits(input)).toBe(true);
  }
  expect(await cell("t2:progress").evaluate(el => getComputedStyle(el).appearance)).toBe("auto");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => localStorage.pm_project)).toBe(before);
  await testInfo.attach("readable-wbs-numbers", { body: await page.screenshot(), contentType: "image/png" });
  await cell("t0:duration").fill("2.25");
  await cell("t0:duration").press("Tab");
  await saved();
  await page.reload();
  await saved();
  await expect(cell("t0:duration")).toHaveValue("2.25");
  expect(await fits(cell("t0:duration"))).toBe(true);
  await expect(cell("t1:progress")).toHaveValue("99.99");
});
