import { test, expect } from "@playwright/test";

test("a baseline retains its own assignee after a rename, deletion and reload", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [{ id: "a", name: "Review", order: 0, parentId: null, duration: 1, startDate: "2027-03-01", assigneeId: "r1" }],
      resources: [{ id: "r1", name: "Original", weeklyCapacity: 5, monthlyCapacity: 20 }],
      levelingOn: false, sprints: [], calendarExceptions: [],
    }));
    localStorage.setItem("pm_versions", JSON.stringify([{
      id: "legacy", name: "Comparison only", createdAt: 1,
      tasks: [{ id: "a", name: "Review", assigneeId: "r1", schedStart: "2027-03-01", schedFinish: "2027-03-01" }],
    }]));
  });
  await page.goto("/project_scheduler.html");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const compare = page.getByRole("combobox", { name: /same project by task ID/ });
  const row = page.locator('[data-baseline-row="a"]');
  const current = page.locator('[data-wbs-cell="a:assignee"]');
  await saved();
  await click("Save version");
  await saved();
  const versions = () => page.evaluate(() => JSON.parse(localStorage.pm_versions));
  const original = await versions();
  const v = original[0];
  expect(v.rawResources[0].name).toBe("Original");

  await click("Resources");
  await page.locator('input[value="Original"]').fill("Current");
  await click("WBS / Gantt");
  await compare.selectOption(v.id);
  await expect(current.locator("option:checked")).toHaveText("Current");
  await expect(row.getByText("Original", { exact: true })).toBeVisible();
  await current.scrollIntoViewIfNeeded();
  await testInfo.attach("saved-and-current-assignee", { body: await page.screenshot(), contentType: "image/png" });

  await compare.selectOption("legacy");
  await expect(row).toContainText("ID r1 (no saved name)");
  await expect(row).not.toContainText("Current");
  await compare.selectOption(v.id);
  await click("Resources");
  await page.getByRole("row").filter({ has: page.locator('input[value="Current"]') })
    .getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await saved();
  await page.reload();
  await compare.selectOption(v.id);
  await expect(current).toHaveValue("");
  await expect(row).toContainText("Original");
  await saved();
  expect(await versions()).toEqual(original);
});
