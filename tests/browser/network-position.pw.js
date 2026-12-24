import { test, expect } from "@playwright/test";

const node = (page, name) => page.locator("svg g[transform]").filter({ has: page.getByText(name, { exact: true }) });
const pos = el => el.evaluate(g => {
  const svg = g.ownerSVGElement.getBoundingClientRect();
  const box = g.querySelector("rect").getBoundingClientRect();
  return {
    x: box.left - svg.left, y: box.top - svg.top,
    fits: box.left >= svg.left && box.top >= svg.top && box.right + 6 <= svg.right && box.bottom + 1 <= svg.bottom,
  };
});
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const stored = page => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks);
const network = page => page.getByRole("button", { name: "Network", exact: true }).click();

async function open(page, rows) {
  const tasks = rows.map((task, order) => ({
    id: task.name, parentId: null, startDate: "2027-04-01", duration: 1, predecessors: [], order, ...task,
  }));
  await page.addInitScript(tasks => {
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], levelingOn: false });
    localStorage.pm_versions = "[]";
  }, tasks);
  await page.goto("/project_scheduler.html");
  await saved(page);
  await network(page);
}

test("manual positions and their link handles stay reachable on a smaller screen without rewriting the plan", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 990, height: 720 });
  await open(page, [
    { name: "Root" }, { name: "Section", parentId: "Root" },
    { name: "Distant", parentId: "Section", diagX: 1810, diagY: 1300 },
    { name: "Legacy", parentId: "Root", diagX: -280, diagY: -100 },
    { name: "Partial", diagX: 580 },
  ]);
  const before = await stored(page);
  await expect(node(page, "Root")).toContainText("Group (2 tasks)");
  await expect(node(page, "Section")).toContainText("Group (1 task)");
  expect(await pos(node(page, "Legacy"))).toMatchObject({ fits: true });
  expect(await pos(node(page, "Partial"))).toMatchObject({ fits: true });
  const far = node(page, "Distant");
  expect(await pos(far)).toEqual({ x: 1810, y: 1300, fits: true });
  await far.scrollIntoViewIfNeeded();
  await expect(far.locator("circle")).toBeInViewport();
  await testInfo.attach("reachable-link-handle", { body: await page.screenshot(), contentType: "image/png" });
  await page.reload();
  await saved(page);
  expect(await stored(page)).toEqual(before);
  await network(page);
  expect(await pos(far)).toEqual({ x: 1810, y: 1300, fits: true });
});

test("a network drag commits once and cancelling a preview preserves both the plan and redo", async ({ page }) => {
  await open(page, [{ name: "Move" }, { name: "Next", predecessors: [{ id: "Move", type: "FS", lag: 0 }] }]);
  const before = await stored(page);
  const task = node(page, "Move");
  const first = await pos(task);
  const rect = await task.locator("rect").first().boundingBox();
  const preview = async (dx, dy) => {
    await page.mouse.move(rect.x + 40, rect.y + 20);
    await page.mouse.down();
    await page.mouse.move(rect.x + 40 + dx, rect.y + 20 + dy, { steps: 12 });
  };
  await preview(312, 145);
  await page.mouse.up();
  const moved = { x: first.x + 312, y: first.y + 145, fits: true };
  await expect.poll(() => pos(task)).toEqual(moved);
  await saved(page);
  expect(await page.evaluate(() => window.getSelection().toString())).toBe("");
  const manual = (await stored(page))[0];
  expect(manual.diagX).toBeCloseTo(moved.x, 2);
  expect(manual.diagY).toBeCloseTo(moved.y, 2);
  await page.keyboard.press("Control+z");
  await expect.poll(() => pos(task)).toEqual(first);
  await saved(page);
  expect(await stored(page)).toEqual(before);

  await preview(150, 90);
  await expect.poll(() => pos(task)).toMatchObject({ x: first.x + 150 });
  await saved(page);
  expect(await stored(page)).toEqual(before);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  await expect.poll(() => pos(task)).toEqual(first);
  await page.keyboard.press("Control+y");
  await expect.poll(() => pos(task)).toEqual(moved);
  await saved(page);
  await page.reload();
  await saved(page);
  await network(page);
  expect(await pos(task)).toEqual(moved);
  expect((await stored(page))[1]).toEqual(before[1]);
});

test("dragging in from the bottom right keeps the pointer, preview and saved coordinates together", async ({ page }) => {
  await page.setViewportSize({ width: 930, height: 660 });
  await open(page, [{ name: "Far", diagX: 1800, diagY: 1250 }, { name: "Here" }]);
  const far = node(page, "Far");
  await far.scrollIntoViewIfNeeded();
  const rect = far.locator("rect").first();
  // Use the SVG rectangle itself, independent of the thicker stroke on selection.
  const box = () => rect.evaluate(r => r.getBoundingClientRect().toJSON());
  const before = await box();
  const scroll = () => far.evaluate(g => {
    const host = g.ownerSVGElement.parentElement;
    return [host.scrollLeft, host.scrollTop];
  });
  const scrolled = await scroll();
  expect(scrolled.every(n => n > 0)).toBe(true);
  await page.mouse.move(before.x + 28, before.y + 34);
  await page.mouse.down();
  await page.mouse.move(before.x + 28 - 120, before.y + 34 - 90, { steps: 10 });
  await expect.poll(() => pos(far)).toEqual({ x: 1680, y: 1160, fits: true });
  expect(await scroll()).toEqual(scrolled);
  await page.mouse.up();
  await saved(page);
  expect((await stored(page))[0]).toMatchObject({ diagX: 1680, diagY: 1160 });
  const after = await box();
  expect(after.x).toBeCloseTo(before.x - 120);
  expect(after.y).toBeCloseTo(before.y - 90);
  await page.keyboard.press("Control+z");
  await expect.poll(() => pos(far)).toEqual({ x: 1800, y: 1250, fits: true });
});
