import { test, expect } from "@playwright/test";

test("deleting a version requires confirmation and Cancel preserves the selected baseline", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const task = { id: "a", name: "Design", parentId: null, order: 0, startDate: "2027-04-01", duration: 1 };
    const plan = { tasks: [task], resources: [], sprints: [], calendarExceptions: [], levelingOn: false };
    const first = {
      id: "approved", name: "Approved", createdAt: 100, tasks: [],
      rawTasks: [task], rawResources: [], rawSprints: [], rawLevelingOn: false,
    };
    const other = { id: "archive", name: "Archive", createdAt: 50, tasks: [] };
    localStorage.setItem("pm_project", JSON.stringify(plan));
    localStorage.setItem("pm_versions", JSON.stringify([first, other]));
  });
  await page.goto("/project_scheduler.html");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const versions = () => page.evaluate(() => JSON.parse(localStorage.getItem("pm_versions")));
  const openVersions = () => page.getByRole("button", { name: /^Versions/ }).click();
  const baseline = page.getByRole("combobox", { name: /same project by task ID/ });
  await saved();
  const before = await versions();
  await baseline.selectOption("approved");
  await openVersions();
  const row = page.getByRole("row").filter({ has: page.locator('input[value="Approved"]') });
  const checkbox = row.getByRole("checkbox");
  await checkbox.check();
  const remove = row.getByRole("button", { name: "Delete", exact: true });
  await remove.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Approved");
  await expect(dialog).toContainText("cannot be undone");
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await testInfo.attach("confirm-version-deletion", { body: await dialog.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(remove).toBeFocused();
  await expect(checkbox).toBeChecked();
  expect(await versions()).toEqual(before);
  await page.getByRole("button", { name: "WBS / Gantt" }).click();
  await expect(baseline).toHaveValue("approved");
  await openVersions();
  await remove.click();
  await dialog.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
  await page.getByRole("button", { name: "WBS / Gantt" }).click();
  await expect(baseline).toHaveValue("");
  await saved();
  await page.reload();
  await saved();
  expect(await versions()).toEqual([before.find(v => v.id === "archive")]);
  await expect(page.locator('[data-wbs-cell="a:name"]')).toHaveValue("Design");
});
