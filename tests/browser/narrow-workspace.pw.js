import { test, expect } from "@playwright/test";

test.use({ isMobile: true, hasTouch: true });
const plan = {
  projectName: "Synthetic",
  tasks: [{ id: "a", parentId: null, order: 0, name: "Review", startDate: "2027-04-01", duration: 1, progress: 0, predecessors: [] }],
  resources: [], levelingOn: false,
  sprints: [{ id: "s", order: 0, name: "Delivery", startDate: "2027-04-01", endDate: "2027-04-15" }],
  calendarExceptions: [{ date: "2027-04-02", type: "holiday", name: "Closed" }],
};
const versions = Array.from({ length: 12 }, (_, index) => ({
  id: "v" + index, name: "Snapshot " + index, createdAt: Date.UTC(2027, 3, 1, 0, index), tasks: [], hasFullSnapshot: false,
}));
async function open(page, width, locale, project = plan) {
  await page.setViewportSize({ width, height: 844 });
  await page.addInitScript(({ locale, plan, versions }) => {
    localStorage.pm_ui_locale = JSON.stringify(locale);
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify(plan);
    localStorage.pm_versions = JSON.stringify(versions);
  }, { locale, plan: project, versions });
  await page.goto("/project_scheduler.html");
  await expect(page.locator('[data-wbs-cell="a:name"]')).toBeVisible();
  await expect(page.getByTestId("save-status")).toHaveText(locale === "ja" ? "このブラウザに保存済み" : "Saved in this browser");
}
const data = page => page.evaluate(() => [JSON.parse(localStorage.pm_project), JSON.parse(localStorage.pm_versions)]);

for (const [locale, width, network] of [["en", 320, "Network"], ["ja", 390, "ネットワーク図"]]) {
  test(locale + " all six tabs stay tappable without shifting the page at " + width + "px", async ({ page }, testInfo) => {
    await open(page, width, locale);
    const tabs = page.getByRole("button", { name: network, exact: true }).locator("..").getByRole("button");
    await expect(tabs).toHaveCount(6);
    const original = await data(page);
    for (const index of [5, 4, 3, 2, 1, 0]) {
      const tab = tabs.nth(index);
      // A locator click can silently pan to a button that a user cannot reach.
      const hit = await tab.evaluate(el => {
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2, y = r.y + r.height / 2;
        return { x, y, reachable: el.contains(document.elementFromPoint(x, y)) && r.x >= 0 &&
          r.right <= window.visualViewport.width && el.scrollWidth <= el.clientWidth };
      });
      expect(hit.reachable).toBe(true);
      await page.touchscreen.tap(hit.x, hit.y);
      await expect(tab).toHaveAttribute("aria-pressed", "true");
      await expect(tabs.and(page.locator('[aria-pressed="true"]'))).toHaveCount(1);
      expect(await page.evaluate(() => window.visualViewport.pageLeft)).toBe(0);
      if (index === 5) {
        await expect(page.getByRole("table").first()).toBeInViewport();
        await testInfo.attach("versions-" + locale + ".png", { body: await page.screenshot(), contentType: "image/png" });
      }
    }
    expect(await data(page)).toEqual(original);
  });
}

function measure(divider) {
  return divider.evaluate(el => {
    const r = el.getBoundingClientRect();
    const table = document.getElementById(el.getAttribute("aria-controls"));
    return {
      table: table.clientWidth, columns: table.firstElementChild.offsetWidth, chart: el.nextElementSibling.clientWidth,
      width: r.width, right: r.right, page: document.documentElement.scrollWidth,
      hit: el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
    };
  });
}

test("the WBS divider starts in reach and supports a keyboard and pointer split across rotation", async ({ page }, testInfo) => {
  await open(page, 320, "en");
  const original = await data(page);
  const divider = page.getByRole("separator", { name: "WBS width" });
  await expect(divider).toHaveAttribute("aria-orientation", "vertical");
  await expect.poll(() => measure(divider)).toMatchObject({ page: 320, right: 320, chart: 0, hit: true });
  const start = await measure(divider);
  expect(start.width).toBeGreaterThanOrEqual(24);
  expect(start.columns).toBeGreaterThan(start.table);
  await divider.focus();
  await divider.press("ArrowLeft");
  await expect(divider).toHaveAttribute("aria-valuenow", String(start.table - 24));
  await divider.press("Home");
  await expect(divider).toHaveAttribute("aria-valuenow", "160");
  expect((await measure(divider)).chart).toBeGreaterThan(100);
  await expect(divider).toBeFocused();
  await testInfo.attach("split-320.png", { body: await page.screenshot(), contentType: "image/png" });
  await divider.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "184");
  await divider.press("End");
  await expect(divider).toHaveAttribute("aria-valuenow", String(start.table));
  await divider.press("Enter");
  const r = await divider.boundingBox();
  const x = r.x + r.width / 2, y = r.y + r.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 69, y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => measure(divider)).toMatchObject({ chart: 69, table: start.table - 69 });
  await page.setViewportSize({ width: 1400, height: 880 });
  await expect.poll(() => measure(divider)).toMatchObject({ table: start.table - 69, page: 1400 });
  await divider.press("Enter");
  await expect.poll(() => measure(divider)).toMatchObject({ table: start.columns });
  await page.setViewportSize({ width: 320, height: 844 });
  await expect.poll(() => measure(divider)).toEqual(start);
  expect(await data(page)).toEqual(original);
});

test("the dependency dialog and both close actions fit the narrow visual viewport", async ({ page }) => {
  const review = plan.tasks[0];
  const blocker = { ...review, id: "b", order: 1, name: "Publish", predecessors: [{ id: "a", type: "FS", lag: 0 }] };
  await open(page, 390, "en", { ...plan, tasks: [review, blocker] });
  const original = await data(page);
  await page.getByRole("button", { name: /^Dependency issues/ }).tap();
  const dialog = page.getByRole("dialog", { name: /^Dependency issues/ });
  await expect(dialog).toBeInViewport({ ratio: 1 });
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect(close).toHaveCount(2);
  await expect(close.first()).toBeInViewport({ ratio: 1 });
  await expect(close.last()).toBeInViewport({ ratio: 1 });
  await close.last().tap();
  await expect(dialog).toHaveCount(0);
  expect(await data(page)).toEqual(original);
});
