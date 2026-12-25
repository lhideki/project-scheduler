import { expect, test } from "@playwright/test";

const cell = (page, id) => page.locator('[data-wbs-cell="' + id + ':predecessors"]');
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const current = async page => {
  await saved(page);
  return page.evaluate(() => JSON.parse(localStorage.pm_project).tasks[1].predecessors[0]);
};
async function open(page, initialLag = 2) {
  await page.addInitScript(lag => {
    if (localStorage.pm_project) return;
    const tasks = ["a", "b", "c"].map((id, order) => ({
      id, order, name: id.toUpperCase(), parentId: null, duration: 1, startDate: "2027-04-01",
      predecessors: order ? [{ id: order === 1 ? "a" : "b", type: "FS", lag }] : [],
    }));
    localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], levelingOn: false });
    localStorage.pm_versions = "[]";
  }, initialLag);
  await page.goto("/project_scheduler.html");
  await saved(page);
  await page.getByRole("button", { name: "Network", exact: true }).click();
  const edge = page.locator('[data-network-from="a"][data-network-to="b"]');
  const editor = page.locator("[data-network-edge-editor]");
  const type = editor.getByRole("combobox", { name: "Dependency type" });
  const lag = editor.getByLabel("Lag (workdays)");
  const close = editor.getByRole("button", { name: "Close", exact: true });
  await edge.focus();
  await page.keyboard.press("Enter");
  await expect(editor).toBeVisible();
  return { edge, editor, type, lag, close };
}

for (const occurrence of [false, true]) {
  test(`editing one of two constraints from the same source preserves its sibling (override=${occurrence})`, async ({ page }, testInfo) => {
    const original = [{ id: "a", type: "FS", lag: 1 }, { id: "a", type: "SS", lag: 5 }];
    const date = "2027-04-02";
    const shared = [{ id: "a", type: "FF", lag: 0 }];
    const tasks = ["a", "b"].map((id, order) => ({
      id, order, name: id.toUpperCase(), parentId: null, duration: 1, startDate: "2027-04-01",
    }));
    if (occurrence) Object.assign(tasks[1], {
      recurrence: { frequency: "daily", interval: 1, endDate: date },
      predecessors: shared, occurrenceOverrides: { [date]: { predecessors: original } },
    });
    else tasks[1].predecessors = original;
    await page.addInitScript(tasks => {
      if (localStorage.pm_project) return;
      localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], levelingOn: false });
      localStorage.pm_versions = "[]";
    }, tasks);
    const stored = async () => {
      await saved(page);
      return page.evaluate(() => JSON.parse(localStorage.pm_project).tasks[1]);
    };
    const read = async () => {
      const task = await stored();
      return occurrence ? task.occurrenceOverrides[date].predecessors : task.predecessors;
    };
    await page.goto("/project_scheduler.html");
    await page.getByRole("button", { name: "Network", exact: true }).click();
    const edges = page.locator(occurrence ? '[data-target-occurrence="2027-04-02"]' : '[data-network-edge]');
    await expect(edges).toHaveCount(2);
    const chosen = edges.filter({ hasText: "SS+5" });
    await chosen.press("Enter");
    const editor = page.locator("[data-network-edge-editor]");
    const type = editor.getByRole("combobox");
    const lag = editor.getByLabel("Lag (workdays)");
    await expect(type).toHaveValue("SS");
    await expect(lag).toHaveValue("5");
    await expect(page.locator('[data-network-edge][aria-expanded="true"]')).toHaveCount(1);
    await lag.fill("3");
    await lag.press("Enter");
    await type.selectOption("SF");
    const updated = [original[0], { id: "a", type: "SF", lag: 3 }];
    expect(await read()).toEqual(updated);
    await testInfo.attach("individual-link.png", { body: await page.screenshot(), contentType: "image/png" });
    await editor.getByRole("button", { name: "Remove dependency" }).click();
    await expect(edges).toHaveCount(1);
    expect(await read()).toEqual([original[0]]);
    await edges.press("Space");
    await editor.getByRole("button", { name: "Close" }).press("Control+z");
    await expect(editor).toHaveCount(0);
    expect(await read()).toEqual(updated);
    await page.reload();
    expect(await read()).toEqual(updated);
    if (occurrence) expect((await stored()).predecessors).toEqual(shared);
  });
}

test("Undo and Redo keep the open dependency editor in sync with its arrow and saved task", async ({ page }, testInfo) => {
  const { edge, type, lag, close } = await open(page);
  await type.selectOption("SS");
  await expect(edge.locator("text")).toHaveText("SS+2");
  await close.press("Control+z");
  await expect(edge.locator("text")).toHaveText("FS+2");
  await expect(type).toHaveValue("FS");
  expect(await current(page)).toEqual({ id: "a", type: "FS", lag: 2 });
  await close.press("Control+Shift+z");
  await expect(type).toHaveValue("SS");
  await lag.fill("-12");
  await lag.press("Enter");
  expect(await current(page)).toMatchObject({ lag: -12 });
  await close.press("Control+z");
  await expect(lag).toHaveValue("2");
  await expect(type).toHaveValue("SS");
  expect(await current(page)).toMatchObject({ type: "SS", lag: 2 });
  await testInfo.attach("dependency-after-undo", { body: await page.screenshot(), contentType: "image/png" });
  await close.press("Control+y");
  await expect(lag).toHaveValue("-12");
  await expect(edge.locator("text")).toHaveText("SS-12");
  await saved(page);
  await page.reload();
  await expect(cell(page, "b")).toHaveValue("1SS-12");
  await expect(cell(page, "c")).toHaveValue("2FS+2");
});

test("an invalid lag cannot silently replace the committed number of workdays", async ({ page }) => {
  const { edge, editor, lag } = await open(page);
  for (const value of ["1.75", "-2.4", "1e1"]) {
    await lag.fill(value);
    await lag.press("Tab");
    await expect(editor.getByRole("alert")).toBeVisible();
    await expect(lag).toHaveAttribute("aria-invalid", "true");
    expect(await current(page)).toEqual({ id: "a", type: "FS", lag: 2 });
    await expect(edge.locator("text")).toHaveText("FS+2");
  }
  await lag.focus();
  await lag.press("Control+a");
  await lag.press("-");
  await lag.press("Tab");
  await expect(editor.getByRole("alert")).toBeVisible();
  expect(await current(page)).toMatchObject({ lag: 2 });
  await lag.fill("0");
  await lag.press("Tab");
  await expect(editor.getByRole("alert")).toHaveCount(0);
  expect(await current(page)).toMatchObject({ lag: 0 });
});

test("keyboard navigation focuses the editor and Escape discards a partial lag and returns to the edge", async ({ page }) => {
  const { edge, editor, type, lag, close } = await open(page);
  await expect(type).toBeFocused();
  const parent = await edge.boundingBox();
  const panel = await editor.boundingBox();
  expect(Math.abs(panel.y - (parent.y + parent.height / 2) - 8)).toBeLessThan(2);
  await page.keyboard.press("Tab");
  await expect(lag).toBeFocused();
  await lag.fill("7");
  await lag.press("Escape");
  await expect(edge).toBeFocused();
  await expect(editor).toHaveCount(0);
  expect(await current(page)).toMatchObject({ lag: 2 });
  await page.keyboard.press("Space");
  await expect(type).toBeFocused();
  await close.click();
  await expect(edge).toBeFocused();
});

test("opening and leaving an older JSON lag untouched never coerces it to an integer", async ({ page }) => {
  const { type, lag, close } = await open(page, 1.25);
  await lag.focus();
  await type.selectOption("SF");
  await close.click();
  expect(await current(page)).toEqual({ id: "a", type: "SF", lag: 1.25 });
});

test("typing a lead is one reversible edit, and intentionally clearing the field restores zero", async ({ page }) => {
  const { lag, close, edge } = await open(page);
  await lag.focus();
  await lag.press("Control+a");
  await lag.pressSequentially("-12");
  expect(await current(page)).toMatchObject({ lag: 2 });
  await lag.press("Tab");
  await expect(edge.locator("text")).toHaveText("FS-12");
  await close.press("Control+z");
  await expect(lag).toHaveValue("2");
  await lag.clear();
  await close.click();
  expect(await current(page)).toMatchObject({ lag: 0 });
});
