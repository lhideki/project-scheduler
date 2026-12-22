import { test, expect } from "@playwright/test";

test("import previews matching versions and warns before losing a restorable snapshot", async ({ page }, testInfo) => {
  const plan = {
    tasks: [{ id: "a", name: "Original", parentId: null, order: 0, startDate: "2027-04-01", duration: 1 }],
    resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
  };
  const old = { id: "same", name: "Restorable", createdAt: 2, tasks: [], rawTasks: plan.tasks, rawResources: [], rawSprints: [] };
  const keep = { id: "local", name: "Kept", createdAt: 1, tasks: [] };
  const incoming = { id: "same", name: "Comparison", createdAt: 3, tasks: [] };
  const extra = { id: "other", name: "New", createdAt: 4, tasks: [] };
  await page.addInitScript(({ plan, old, keep }) => {
    if (localStorage.getItem("pm_project")) return;
    localStorage.setItem("pm_project", JSON.stringify(plan));
    localStorage.setItem("pm_versions", JSON.stringify([old, keep]));
  }, { plan, old, keep });
  await page.goto("/project_scheduler.html");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const stored = () => page.evaluate(() => [localStorage.pm_project, localStorage.pm_versions]);
  const dialog = page.getByRole("dialog");
  async function select(versions) {
    const data = { ...plan, schemaVersion: 1, exportedAt: "2027-04-01T00:00:00Z", tasks: [], versions };
    await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
      name: "next.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
    });
    await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  }
  await saved();
  const before = await stored();
  await select([incoming, extra]);
  await expect(dialog).toContainText("1 saved version with a matching ID");
  await expect(dialog).toContainText("1 version will become comparison-only");
  await expect(dialog).toContainText("1 local version will be kept");
  await testInfo.attach("import-preview", { body: await dialog.screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await stored()).toEqual(before);
  await select([extra]);
  await expect(dialog).not.toContainText("matching ID");
  await expect(dialog).toContainText("2 local versions will be kept");
  await page.keyboard.press("Escape");
  await select([old]);
  await expect(dialog).not.toContainText("comparison-only");
  await page.keyboard.press("Escape");
  await select([incoming, extra]);
  await dialog.getByRole("button", { name: "Import", exact: true }).click();
  await expect(dialog).toBeHidden();
  await saved();
  await page.reload();
  await saved();
  const [project, versions] = (await stored()).map(value => JSON.parse(value));
  expect(project.tasks).toEqual([]);
  expect(versions.map(v => v.id)).toEqual(["other", "same", "local"]);
  expect(versions[1]).toMatchObject({ name: "Comparison", hasFullSnapshot: false });
  expect(versions[1]).not.toHaveProperty("rawTasks");
});
