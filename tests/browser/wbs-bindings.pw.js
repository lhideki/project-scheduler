import { test, expect } from "@playwright/test";

test("editing a large WBS shares dependency bindings across rows and still invalidates drafts on renumbering", async ({ page }, testInfo) => {
  const count = 128;
  await page.addInitScript(count => {
    const tasks = Array.from({ length: count }, (_, order) => ({
      id: "unique-row-" + order, name: "Task " + order, order, parentId: null,
      duration: 1, startDate: "2027-04-01", predecessors: [],
    }));
    localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], levelingOn: false });
    localStorage.pm_versions = "[]";

    // Count snapshots of the whole table, independent of machine speed or other JSON payloads.
    window.bindingCopies = 0;
    const stringify = JSON.stringify;
    JSON.stringify = function (value, ...args) {
      if (value?.[1] === "unique-row-0" && value?.[count] === "unique-row-" + (count - 1)) window.bindingCopies++;
      return stringify.call(this, value, ...args);
    };
  }, count);
  await page.goto("/project_scheduler.html");
  const name = page.locator('[data-wbs-cell="unique-row-1:name"]');
  const draft = page.locator('[data-wbs-cell="unique-row-2:predecessors"]');
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await saved();
  await draft.fill("1FS, invalid");
  await draft.press("Tab");
  await expect(draft).toHaveAttribute("aria-invalid", "true");
  await name.focus();
  const mountAndDraft = await page.evaluate(() => window.bindingCopies);
  await name.fill("Revised");
  await saved();
  await expect(draft).toHaveValue("1FS, invalid");
  await expect(draft).toHaveAttribute("aria-invalid", "true");
  const edit = await page.evaluate(() => window.bindingCopies) - mountAndDraft;
  await name.press("Tab");
  await expect(draft).toHaveValue("");
  await expect(draft).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.locator('[data-wbs-row-id="unique-row-1"]')).toHaveText("1.1");
  await testInfo.attach("wbs-binding-copies", { body: JSON.stringify({ count, mountAndDraft, edit }), contentType: "application/json" });
  expect(mountAndDraft).toBeLessThan(count / 2);
  expect(edit).toBeLessThan(count / 2);
});
