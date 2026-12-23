import { test, expect } from "@playwright/test";

test.use({ isMobile: true, hasTouch: true });
const resources = [
  { id: "a", name: "担当者甲（サンプル）", weeklyCapacity: 5, monthlyCapacity: 20 },
  { id: "b", name: "担当者乙（サンプル）", weeklyCapacity: 4, monthlyCapacity: 16 },
];
const stored = page => page.evaluate(() => JSON.parse(localStorage.pm_project).resources);

for (const [width, locale] of [[320, "ja"], [390, "en"]]) {
  test(`editing a resource name at ${width}px keeps both limits and the next row reachable`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.addInitScript(({ resources, locale }) => {
      localStorage.pm_ui_locale = JSON.stringify(locale);
      if (!localStorage.pm_project) localStorage.pm_project = JSON.stringify({ tasks: [], resources });
    }, { resources, locale });
    await page.goto("/project_scheduler.html");
    const ja = locale === "ja";
    const open = () => page.getByRole("button", { name: ja ? "リソース" : "Resources", exact: true }).tap();
    await open();
    const row = page.getByRole("row").nth(1);
    const name = row.getByRole("textbox");
    const week = row.getByRole("spinbutton", { name: ja ? /週次上限/ : /Weekly limit/ });
    const month = row.getByRole("spinbutton", { name: ja ? /月次上限/ : /Monthly limit/ });
    const docWidth = () => page.evaluate(() => document.documentElement.scrollWidth);
    const before = await docWidth();
    // The padding is part of the tap target even when the text itself is very narrow.
    await row.getByRole("cell").first().tap({ position: { x: 4, y: 12 } });
    await expect(name).toBeFocused();
    await expect(name).toHaveAccessibleName(ja ? "名前" : "Name");
    await expect(name).toBeInViewport({ ratio: 1 });
    expect(await name.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(150);
    expect(await docWidth()).toBe(before);
    await testInfo.attach("editing-resource-name-" + locale, { body: await page.screenshot(), contentType: "image/png" });
    await name.fill("Team A");
    await week.tap();
    await expect(week).toBeFocused();
    await week.fill("2.5");
    await week.press("Tab");
    await expect(month).toBeFocused();
    await expect(month).toBeInViewport({ ratio: 1 });
    await month.fill("12.25");
    await month.press("Tab");
    const remove = row.getByRole("button");
    await expect(remove).toBeFocused();
    await expect(remove).toBeInViewport();
    await remove.press("Tab");
    const next = page.getByRole("row").nth(2).getByRole("textbox");
    await expect(next).toBeFocused();
    await expect(next).toBeInViewport({ ratio: 1 });
    await expect(next).toHaveValue(resources[1].name);
    const expected = [{ id: "a", name: "Team A", weeklyCapacity: 2.5, monthlyCapacity: 12.25 }, resources[1]];
    await expect.poll(() => stored(page)).toEqual(expected);
    await page.reload();
    await open();
    await expect(name).toHaveValue("Team A");
    await expect(week).toHaveValue("2.5");
    await expect(month).toHaveValue("12.25");
    expect(await stored(page)).toEqual(expected);
  });
}

test("editing a fractional capacity with the arrow keys preserves the fractional part", async ({ page }) => {
  const person = { ...resources[0], weeklyCapacity: 2.5, monthlyCapacity: 12.25 };
  await page.addInitScript(resource => {
    if (!localStorage.pm_project) localStorage.pm_project = JSON.stringify({ tasks: [], resources: [resource] });
  }, person);
  await page.goto("/project_scheduler.html");
  await page.getByRole("button", { name: "Resources", exact: true }).click();
  const limits = page.getByRole("row").nth(1).getByRole("spinbutton");
  await expect(limits).toHaveCount(2);
  const [week, month] = await limits.all();
  for (const [input, initial] of [[week, 2.5], [month, 12.25]]) {
    await expect(input).toHaveValue(String(initial));
    expect(await input.evaluate(el => el.validity.valid)).toBe(true);
    await input.press("ArrowUp");
    await expect(input).toHaveValue(String(initial + 1));
    await input.press("ArrowDown");
    await expect(input).toHaveValue(String(initial));
  }
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  expect(await stored(page)).toEqual([person]);
});
