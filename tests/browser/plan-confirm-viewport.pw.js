import { test, expect } from "@playwright/test";

test.use({ isMobile: true, hasTouch: true, viewport: { width: 320, height: 568 } });

const tasks = [{
  id: "a", name: "Design", order: 0, parentId: null, duration: 2,
  startDate: "2027-03-01", predecessors: [], progress: 0,
}];
const project = {
  projectName: "Synthetic plan", tasks, resources: [], sprints: [], levelingOn: false,
  calendarExceptions: [{ date: "2027-03-02", type: "holiday", name: "Day off" }],
};
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");

async function checkActions(page, action) {
  const dialog = page.getByRole("dialog");
  await expect(button(dialog, "Cancel")).toBeFocused();
  // A fixed panel can fit the (wider) layout viewport but still be outside
  // the screen. Check both actions against the user's actual visible area.
  for (const name of ["Cancel", action]) {
    await expect.poll(() => button(dialog, name).evaluate(el => {
      const r = el.getBoundingClientRect(), v = window.visualViewport;
      return r.left >= v.offsetLeft && r.top >= v.offsetTop &&
        r.right <= v.offsetLeft + v.width && r.bottom <= v.offsetTop + v.height;
    })).toBe(true);
  }
}

test("plan import keeps both actions on screen after rotating a phone", async ({ page }, testInfo) => {
  await page.goto("/project_scheduler.html");
  await saved(page);
  const open = async () => {
    const chooser = page.waitForEvent("filechooser");
    await button(page, "Import").tap();
    await (await chooser).setFiles({
      name: "plan.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({
        schemaVersion: 1, exportedAt: "2027-01-01T00:00:00Z", ...project, versions: [],
      })),
    });
    await checkActions(page, "Import");
  };
  const dialog = page.getByRole("dialog");
  const before = await page.evaluate(() => localStorage.pm_project);
  await open();
  await testInfo.attach("import-portrait", { body: await page.screenshot(), contentType: "image/png" });
  await button(dialog, "Cancel").tap();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.pm_project)).toBe(before);
  await open();
  await page.setViewportSize({ width: 568, height: 320 });
  await checkActions(page, "Import");
  await testInfo.attach("import-landscape", { body: await page.screenshot(), contentType: "image/png" });
  await button(dialog, "Import").tap();
  await expect(page.getByTestId("project-name")).toHaveText(project.projectName);
  await saved(page);
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText(project.projectName);
});

test("a legacy restore warning on a phone can be dismissed without losing holidays", async ({ page }, testInfo) => {
  await page.addInitScript(project => {
    localStorage.setItem("pm_project", JSON.stringify(project));
    localStorage.setItem("pm_versions", JSON.stringify([{
      id: "old", name: "Legacy", createdAt: 1, tasks: [],
      rawTasks: project.tasks, rawResources: [], rawSprints: [],
    }]));
  }, project);
  await page.goto("/project_scheduler.html");
  await saved(page);
  // Keyboard navigation also reaches the last tab of a wide tab strip.
  await page.getByRole("button", { name: /^Versions/ }).press("Enter");
  await page.getByRole("row").filter({ has: page.locator('input[value="Legacy"]') })
    .getByRole("button", { name: /^Restore/ }).press("Enter");
  await checkActions(page, "Restore");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("clear all current holiday and workday overrides (1 total)");
  await testInfo.attach("restore-portrait", { body: await page.screenshot(), contentType: "image/png" });
  await button(dialog, "Cancel").tap();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_project).calendarExceptions))
    .toEqual(project.calendarExceptions);
});
