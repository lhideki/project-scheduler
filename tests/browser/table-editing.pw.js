import { test, expect } from "@playwright/test";

test.use({ isMobile: true, hasTouch: true });
const sprint = { id: "s", name: "Delivery", theme: "Demo", order: 0, startDate: "2027-04-01", endDate: "2027-04-09" };
const holiday = { date: "2027-04-08", type: "holiday", name: "Closed" };
const plan = { projectName: "Synthetic", tasks: [], resources: [], sprints: [sprint], calendarExceptions: [holiday], levelingOn: false };
const version = { id: "v", name: "Original", createdAt: Date.parse("2027-04-01T01:00:00Z"), tasks: [], hasFullSnapshot: true,
  rawTasks: [], rawResources: [], rawSprints: [sprint], rawCalendarExceptions: [holiday], rawLevelingOn: true };
const tables = [
  { key: "sprints", tab: [/^Sprints/, /^スプリント/], name: ["Name", "名称"], column: 0 },
  { key: "calendar", tab: [/^Calendar/, /^カレンダー/], name: ["Name", "名称"], column: 2 },
  { key: "versions", tab: [/^Versions/, /^バージョン/], name: ["Name", "名前"], column: 1 },
];

async function open(page, ja) {
  await page.setViewportSize({ width: ja ? 390 : 320, height: 844 });
  await page.addInitScript(({ plan, version, ja }) => {
    localStorage.pm_ui_locale = JSON.stringify(ja ? "ja" : "en");
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify(plan);
    localStorage.pm_versions = JSON.stringify([version]);
  }, { plan, version, ja });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText(ja ? "このブラウザに保存済み" : "Saved in this browser");
}
const read = page => page.evaluate(() => [JSON.parse(localStorage.pm_project), JSON.parse(localStorage.pm_versions)]);
const hit = locator => locator.evaluate(el => {
  const r = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
});

for (const { key, tab, name, column } of tables) {
  test("the last " + key + " action is reachable by horizontal scrolling at 320px", async ({ page }, testInfo) => {
    await open(page, false);
    const before = await read(page);
    await page.getByRole("button", { name: tab[0] }).first().tap();
    const row = page.getByRole("table").first().getByRole("row").nth(1);
    const last = row.getByRole("button", { name: "Delete", exact: true });
    await expect(last).toBeVisible();
    await expect(page.getByText("Scroll sideways to see all columns")).toBeInViewport();
    // Do not use locator.click() to prove reachability. It can scroll hidden overflows.
    await expect(row).toBeInViewport();
    const region = row.locator("xpath=ancestor::table/..");
    await expect(region).toHaveRole("region");
    await expect(region).toHaveAccessibleDescription(/Scroll sideways to see all columns/);
    await region.focus();
    // Let the browser finish the key's smooth scroll before sending the wheel.
    await region.evaluate(el => {
      el.addEventListener("scrollend", () => { el.dataset.keyScroll = String(el.scrollLeft); }, { once: true });
    });
    await region.press("ArrowRight");
    await expect.poll(() => region.evaluate(el => Number(el.dataset.keyScroll))).toBeGreaterThan(0);
    const r = await row.boundingBox();
    await page.mouse.move(65, r.y + r.height / 2);
    await page.mouse.wheel(900, 0);
    await expect.poll(() => hit(last)).toBe(true);
    await testInfo.attach("right-edge-" + key, { body: await page.screenshot(), contentType: "image/png" });
    const actions = key === "versions" ? [row.getByRole("button", { name: /^Restore/ }), last] : [last];
    for (const action of actions) {
      expect(await hit(action)).toBe(true);
      await action.tap();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
      await expect(dialog).toHaveCount(0);
    }
    expect(await read(page)).toEqual(before);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(region).not.toHaveAttribute("tabindex", "0");
    await expect(page.getByText("Scroll sideways to see all columns")).toHaveCount(0);
  });

  test("the narrow " + key + " name cell supports touch editing and a second control", async ({ page }, testInfo) => {
    await open(page, true);
    const tabButton = page.getByRole("button", { name: tab[1] }).first();
    await tabButton.tap();
    const row = page.getByRole("table").first().getByRole("row").nth(1);
    const cell = row.getByRole("cell").nth(column);
    const input = cell.getByRole("textbox");
    await input.tap();
    await expect(input).toBeFocused();
    await expect(input).toHaveAccessibleName(name[1]);
    await expect(input).toBeInViewport({ ratio: 0.99 });
    expect(await input.evaluate(el => el.clientWidth)).toBeGreaterThanOrEqual(150);
    await input.fill("First edit");
    await testInfo.attach("name-" + key, { body: await page.screenshot(), contentType: "image/png" });
    if (key === "sprints") {
      const theme = row.getByRole("textbox", { name: "テーマ" });
      await theme.tap();
      await expect(theme).toBeFocused();
      await expect(theme).toBeInViewport({ ratio: 0.99 });
      await theme.fill("New theme");
    } else if (key === "calendar") {
      const type = row.getByRole("combobox", { name: "種別" });
      await type.selectOption("workday");
      await expect(type).toHaveValue("workday");
    } else {
      await row.getByRole("checkbox").tap();
      await expect(row.getByRole("checkbox")).toBeChecked();
    }
    await input.blur();
    await expect(page.getByTestId("save-status")).toHaveText("このブラウザに保存済み");
    await page.reload();
    await tabButton.tap();
    await expect(input).toHaveValue("First edit");
    const [current, history] = await read(page);
    expect(current.sprints).toEqual([key === "sprints" ? { ...sprint, name: "First edit", theme: "New theme" } : sprint]);
    expect(current.calendarExceptions).toEqual([key === "calendar" ? { ...holiday, name: "First edit", type: "workday" } : holiday]);
    expect(history).toEqual([key === "versions" ? { ...version, name: "First edit" } : version]);
  });
}
