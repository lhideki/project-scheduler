import { test, expect } from "@playwright/test";

test.use({ hasTouch: true });

const task = (id, order, parentId = null) => ({
  id, name: id, parentId, order, duration: id === "A" ? 6 : 1, progress: 0, startDate: "2027-04-01",
  predecessors: id === "B" ? [{ id: "A", type: "FS", lag: 0 }] : [],
});
const plan = {
  tasks: [task("A", 0), task("B", 1), task("C", 0, "B"), task("D", 1, "B"), task("E", 2)],
  resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
};
const version = { id: "v", name: "Baseline", createdAt: Date.UTC(2027, 3, 1), tasks: [], hasFullSnapshot: false };
const number = (page, id) => page.locator('[data-wbs-row-id="' + id + '"]');
const grip = (page, id) => number(page, id).locator("../..").getByTitle("Drag to reorder");
const control = (page, name) => page.getByRole("button", { name, exact: true });
const read = page => page.evaluate(() => [JSON.parse(localStorage.pm_project), JSON.parse(localStorage.pm_versions)]);

test.beforeEach(async ({ page }) => {
  await page.addInitScript(({ plan, version }) => {
    localStorage.pm_ui_locale = JSON.stringify("en");
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify(plan);
    localStorage.pm_versions = JSON.stringify([version]);
  }, { plan, version });
  await page.goto("/project_scheduler.html");
  await expect(number(page, "D")).toHaveText("2.2");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
});

async function drag(page, source, target, offset) {
  const from = await grip(page, source).boundingBox();
  const to = await grip(page, target).boundingBox();
  const x = from.x + from.width / 2;
  await page.mouse.move(x, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, to.y + to.height / 2 + offset, { steps: 6 });
  await page.mouse.up();
}

for (const comparison of [false, true]) {
  test("clicking, tapping and releasing inside the source keeps the hierarchy with comparison " + comparison, async ({ page }, testInfo) => {
    if (comparison) await page.getByRole("combobox", { name: /^Compare versions/ }).selectOption("v");
    const before = await read(page);
    await grip(page, "B").click();
    await expect(number(page, "B")).toHaveText("2");
    await grip(page, "B").tap();
    await expect(number(page, "B")).toHaveText("2");
    await grip(page, "D").click();
    await expect(number(page, "D")).toHaveText("2.2");
    await drag(page, "B", "C", -3);
    await drag(page, "B", "D", comparison ? 25 : 6);
    await expect(number(page, "B")).toHaveText("2");
    await expect(number(page, "C")).toHaveText("2.1");
    await expect(number(page, "D")).toHaveText("2.2");
    await expect(control(page, "Undo")).toBeDisabled();
    await testInfo.attach("group-retained.png", { body: await page.screenshot(), contentType: "image/png" });
    await page.reload();
    await expect(number(page, "D")).toHaveText("2.2");
    expect(await read(page)).toEqual(before);
  });
}

test("a deliberate drop keeps a collapsed group's children and a stray tap preserves Redo", async ({ page }) => {
  const before = await read(page);
  const collapse = page.locator('[data-wbs-cell="B:name"]').locator("..").getByRole("button");
  await collapse.click();
  await expect(number(page, "C")).toHaveCount(0);
  await drag(page, "B", "A", -8);
  await expect(number(page, "B")).toHaveText("1");
  await collapse.click();
  await expect(number(page, "D")).toHaveText("1.2");
  await control(page, "Undo").click();
  await expect(number(page, "B")).toHaveText("2");
  await grip(page, "D").tap();
  await expect(control(page, "Redo")).toBeEnabled();
  await control(page, "Redo").click();
  await expect(number(page, "D")).toHaveText("1.2");
  await expect.poll(async () => (await read(page))[0].tasks.find(t => t.id === "B").order).toBe(0);
  const [moved, versions] = await read(page);
  expect(versions).toEqual(before[1]);
  expect(moved.tasks.map(t => [t.id, t.parentId, t.predecessors])).toEqual(before[0].tasks.map(t => [t.id, t.parentId, t.predecessors]));
  await control(page, "Undo").click();
  await expect.poll(() => read(page)).toEqual(before);
});

test("lifting a second pointer cannot drop a row grabbed by the mouse", async ({ page }) => {
  const before = await read(page);
  const a = await grip(page, "A").boundingBox();
  const d = await grip(page, "D").boundingBox();
  const x = d.x + d.width / 2;
  await page.mouse.move(x, d.y + d.height / 2);
  await page.mouse.down();
  await page.touchscreen.tap(x + 65, a.y + 1);
  await expect(number(page, "D")).toHaveText("2.2");
  await expect(control(page, "Undo")).toBeDisabled();

  // Ignoring the unrelated pointerup must keep the original capture alive.
  await page.mouse.move(x, a.y + 1, { steps: 6 });
  await page.mouse.up();
  await expect(number(page, "D")).toHaveText("1");
  await control(page, "Undo").click();
  await expect(number(page, "D")).toHaveText("2.2");
  await expect.poll(() => read(page)).toEqual(before);
});
