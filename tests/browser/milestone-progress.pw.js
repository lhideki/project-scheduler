import { test, expect } from "@playwright/test";

const progress = (page, id) => page.locator(`[data-wbs-cell="${id}:progress"]`);
const row = (page, id) => page.locator(`[data-wbs-row-id="${id}"]`).locator("../..");
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const stored = page => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks);

async function open(page) {
  await page.addInitScript(() => {
    if (localStorage.pm_project) return;
    const task = (id, order, extra) => ({
      id, name: id, order, parentId: null, startDate: "2027-04-01", duration: 1.5, predecessors: [], ...extra,
    });
    const tasks = [
      task("Group", 0), task("Review", 0, { parentId: "Group", progress: 40 }),
      task("Gate", 1, { milestone: true, milestoneMode: "fixed", fixedDate: "2027-04-01", duration: 0, progress: 8.96 }),
    ];
    localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], levelingOn: false });
    localStorage.pm_versions = "[]";
  });
  await page.goto("/project_scheduler.html");
  await saved(page);
}

test("a converted milestone shows the same partial progress as the group, including after Undo", async ({ page }, testInfo) => {
  await open(page);
  const task = row(page, "Review");
  const check = progress(page, "Review");
  await task.getByTitle("Click to change to a milestone").click();
  await saved(page);
  await expect(row(page, "Group").getByText("40%", { exact: true })).toBeVisible();
  expect((await stored(page))[1]).toMatchObject({ milestone: true, progress: 40 });
  await expect(check).toBeChecked({ indeterminate: true });
  await expect(check).toHaveAccessibleDescription(/40%/);
  await expect(task.getByText("40%", { exact: true })).toBeVisible();
  await testInfo.attach("milestone-partial", { body: await task.screenshot(), contentType: "image/png" });
  await page.locator('[data-wbs-cell="Review:sprint"]').press("ArrowRight");
  await expect(check).toBeFocused();
  await page.keyboard.press("Space");
  await expect(check).toBeFocused();
  await expect(check).toBeChecked();
  await expect(check).toHaveJSProperty("indeterminate", false);
  await saved(page);
  expect((await stored(page))[1].progress).toBe(100);
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(check).toBeChecked({ indeterminate: true });
  await saved(page);
  await page.reload();
  await saved(page);
  await expect(check).toBeChecked({ indeterminate: true });
  await task.getByTitle("Click to change to a task").click();
  await saved(page);
  await expect(check).toHaveValue("40");
  expect((await stored(page))[1]).toMatchObject({ milestone: false, progress: 40, duration: 1.5 });
});

test("the fixed milestone editor preserves fractional values until the user marks the milestone complete", async ({ page }) => {
  await open(page);
  const before = await stored(page);
  const gate = row(page, "Gate");
  await expect(progress(page, "Gate")).toBeChecked({ indeterminate: true });
  await expect(gate.getByText("8.96%", { exact: true })).toBeVisible();
  const bar = page.getByRole("group", { name: /Gate.*8\.96%/ });
  await bar.focus();
  await expect(page.getByText("In progress (8.96%)", { exact: true })).toBeVisible();
  await bar.blur();
  await expect(page.getByText("In progress (8.96%)", { exact: true })).toHaveCount(0);
  await gate.getByTitle("Open details").click();
  const dialog = page.getByRole("dialog");
  const check = dialog.getByRole("checkbox", { name: "Completed", exact: true });
  await expect(check).toBeChecked({ indeterminate: true });
  await expect(check).toHaveAccessibleDescription(/8\.96%/);
  await expect(dialog.getByText("8.96%", { exact: true })).toBeVisible();
  expect(await stored(page)).toEqual(before);
  await check.click();
  await expect(check).toBeChecked();
  await expect(dialog.getByText("8.96%", { exact: true })).toHaveCount(0);
  await check.click();
  await expect(check).not.toBeChecked();
  await expect(check).toHaveJSProperty("indeterminate", false);
  await page.keyboard.press("Escape");
  await saved(page);
  expect((await stored(page))[2].progress).toBe(0);
  await expect(progress(page, "Gate")).not.toBeChecked();
});
