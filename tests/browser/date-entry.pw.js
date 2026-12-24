import { test, expect } from "@playwright/test";

const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const project = page => page.evaluate(() => JSON.parse(localStorage.pm_project));
const cell = (page, id = "t") => page.locator(`[data-wbs-cell="${id}:startDate"]`);

async function open(page) {
  await page.addInitScript(() => {
    if (localStorage.pm_project) return;
    const first = { id: "t", name: "Task", parentId: null, order: 0, duration: 1, startDate: "2027-04-01", predecessors: [] };
    localStorage.pm_project = JSON.stringify({
      tasks: [first, { ...first, id: "m", name: "Gate", order: 1, duration: 0, milestone: true, milestoneMode: "fixed", fixedDate: first.startDate }],
      sprints: [{ id: "s", name: "Alpha", order: 0, startDate: first.startDate, endDate: "2027-04-10" }],
      resources: [], calendarExceptions: [{ date: first.startDate, type: "workday", name: "Special" }], levelingOn: false,
    });
    localStorage.pm_versions = "[]";
  });
  await page.goto("/project_scheduler.html");
  await saved(page);
}

// Chromium en-US edits month, day, then year. A single digit in the last
// segment emits a complete date such as 0002-04-01 before the next keystroke.
async function yearField(page, input) {
  await input.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(input).toBeFocused();
}

test("typing a year does not send its intermediate dates to the Gantt, storage or Undo", async ({ page }, testInfo) => {
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await open(page);
  const before = await project(page);
  // Bound the test if a regression attempts to construct two millennia of day cells.
  await page.evaluate(() => {
    const iso = Date.prototype.toISOString;
    let calls = 0;
    Date.prototype.toISOString = function () {
      if (++calls > 20000) throw new Error("Unexpected calendar expansion during year entry");
      return iso.call(this);
    };
  });
  const input = cell(page);
  await yearField(page, input);
  const values = [];
  for (const digit of "202") {
    await page.keyboard.press(digit);
    expect(errors).toEqual([]);
    values.push(await input.inputValue());
    await saved(page);
    expect(await project(page)).toEqual(before);
  }
  expect(values).toEqual(["0002-04-01", "0020-04-01", "0202-04-01"]);
  await page.keyboard.press("8");
  await expect(input).toHaveValue("2028-04-01");
  await input.press("Enter");
  await saved(page);
  expect((await project(page)).tasks[0].startDate).toBe("2028-04-01");
  await testInfo.attach("year-input", { body: JSON.stringify({ values, saved: await input.inputValue() }), contentType: "application/json" });
  await page.keyboard.press("Control+z");
  await expect(input).toHaveValue("2027-04-01");
  await saved(page);
  expect(await project(page)).toEqual(before);
  expect(errors).toEqual([]);
});

test("a five-digit year leaves the last usable date intact across task, milestone, sprint and calendar inputs", async ({ page }) => {
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await open(page);
  const before = await project(page);
  async function reject(input) {
    await input.fill("10000-04-01");
    expect(errors).toEqual([]);
    await input.blur();
    await expect(input).toHaveValue("2027-04-01");
    await saved(page);
    expect(await project(page)).toEqual(before);
  }
  await reject(cell(page));
  await reject(cell(page, "m"));
  await page.getByRole("button", { name: /^Sprints/ }).click();
  await reject(page.locator('input[type="date"]').first());
  await page.getByRole("button", { name: /^Calendar/ }).click();
  const date = page.locator('input[type="date"]').first();
  await reject(date);
  await date.fill("2027-04-02");
  await saved(page);
  await page.reload();
  await saved(page);
  expect((await project(page)).calendarExceptions[0].date).toBe("2027-04-02");
  expect(errors).toEqual([]);
});

test("leaving a partial year restores the old date, while deliberate calendar edits and clears still work", async ({ page }) => {
  await open(page);
  const before = await project(page);
  await page.getByRole("button", { name: /^Calendar/ }).click();
  const date = page.locator('input[type="date"]').first();
  await yearField(page, date);
  await page.keyboard.type("20");
  await expect(date).toHaveAttribute("aria-invalid", "true");
  await expect(date).toHaveValue("0020-04-01");
  await date.blur();
  await expect(date).toHaveValue("2027-04-01");
  await expect(date).not.toHaveAttribute("aria-invalid", "true");
  await saved(page);
  expect(await project(page)).toEqual(before);
  await date.fill("0099-04-01");
  await saved(page);
  expect((await project(page)).calendarExceptions[0].date).toBe("0099-04-01");
  await date.fill("");
  await saved(page);
  expect((await project(page)).calendarExceptions[0].date).toBe("");
});
