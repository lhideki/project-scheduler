import { test, expect } from "@playwright/test";

const deadline = "2027-04-20";
const fs = id => [{ id, type: "FS", lag: 0 }];
const task = (id, order, startDate, predecessors = []) => ({
  id, name: id, order, parentId: null, startDate, duration: 1, progress: 0, predecessors,
});

test("the project finish matches the saved schedule when a fixed date precedes the stored start", async ({ page }, testInfo) => {
  const plan = {
    schemaVersion: 1, exportedAt: "2027-04-01T00:00:00.000Z", levelingOn: false,
    tasks: [
      task("Design", 0, "2027-04-06"),
      { ...task("Decision", 1, "2027-04-19", fs("Design")), duration: 0, milestone: true, milestoneMode: "fixed", fixedDate: "2027-04-07" },
    ],
    resources: [], sprints: [], versions: [], calendarExceptions: [],
  };
  await page.goto("/project_scheduler.html");
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
    name: "fixed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByText("Finish Apr 7, 2027", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await page.getByRole("button", { name: /^Versions/ }).click();
  await expect(page.getByRole("cell", { name: "Apr 7, 2027", exact: true })).toBeVisible();
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_project).tasks[1].startDate)).toBe("2027-04-19");
  await testInfo.attach("finish-and-snapshot.png", { body: await page.screenshot(), contentType: "image/png" });
});

for (const levelingOn of [false, true]) {
  test(`a short project keeps its fixed milestone and schedules the next working day (leveling ${levelingOn})`, async ({ page }) => {
    const plan = {
      schemaVersion: 1, exportedAt: "2027-04-01T03:00:00.000Z", levelingOn,
      tasks: [
        task("Design", 0, "2027-04-01"),
        { ...task("Decision", 1, deadline, fs("Design")), duration: 0, milestone: true, milestoneMode: "fixed", fixedDate: deadline },
        task("Build", 2, "2027-04-05", fs("Decision")),
      ],
      resources: [], sprints: [], versions: [], calendarExceptions: [],
    };
    const button = name => page.getByRole("button", { name, exact: true });
    const successor = page.locator('[data-wbs-cell="Build:startDate"]');
    await page.goto("/project_scheduler.html");
    await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
      name: "fixed.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(plan)),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    await button("Run auto-scheduling").click();
    await expect(successor).toHaveValue("2027-04-21");
    await expect(page.locator('[data-wbs-cell="Decision:startDate"]')).toHaveValue(deadline);
    await page.locator('[data-wbs-row-id="Decision"]').click();
    await button("Details").click();
    // The editable due date alone cannot establish the scheduled date.
    await expect(page.getByRole("dialog").getByText("Apr 20, 2027", { exact: true })).toHaveCount(2);
    await page.keyboard.press("Escape");
    await button("Run auto-scheduling").click();
    await expect(page.getByRole("region", { name: "Recalculation result" })).toContainText("Tasks with changed start dates: 0");
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    await page.reload();
    await expect(successor).toHaveValue("2027-04-21");
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("pm_project")).tasks);
    expect(stored[1]).toMatchObject({ startDate: deadline, fixedDate: deadline });
    expect(stored[2].predecessors).toEqual(fs("Decision"));
  });
}
