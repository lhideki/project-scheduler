import { test, expect } from "@playwright/test";

const row = (page, id) => page.locator(`[data-wbs-row-id="${id}"]`);
const name = (page, id) => page.locator(`[data-wbs-cell="${id}:name"]`);
const action = (page, name) => page.getByRole("button", { name, exact: true });

async function load(page, tasks) {
  await page.addInitScript(tasks => {
    if (localStorage.getItem("pm_project") !== null) return;
    localStorage.setItem("pm_project", JSON.stringify({ tasks, sprints: [], resources: [], levelingOn: false }));
    localStorage.setItem("pm_versions", "[]");
  }, tasks);
  await page.goto("/project_scheduler.html");
}

test("indenting below the predecessor explains the ignored constraint until Undo", async ({ page }, testInfo) => {
  const tasks = ["Build", "Package"].map((id, order) => ({
    id, name: id, order, parentId: null, startDate: order ? "2027-04-05" : "2027-04-01", duration: 1,
    predecessors: order ? [{ id: "Build", type: "FS", lag: 1 }] : [],
  }));
  await load(page, tasks);
  const warning = action(page, "Dependency issues 1");
  await expect(row(page, "Package")).toHaveText("2");
  await expect(warning).toHaveCount(0);
  await name(page, "Package").click();
  await action(page, "Indent").click();
  await expect(row(page, "Package")).toHaveText("1.1");
  await warning.click();
  const dialog = page.getByRole("dialog", { name: /^Dependency issues/ });
  await expect(dialog).toContainText("Ignored ancestor dependency");
  await expect(dialog).toContainText("Package");
  await expect(dialog).toContainText("Build");
  await expect(dialog).toContainText("FS+1");
  await testInfo.attach("ignored-parent-link.png", { body: await page.screenshot(), contentType: "image/png" });
  await dialog.getByRole("button", { name: /Ignored ancestor dependency/ }).click();
  await expect(page.locator('[data-wbs-cell="Package:predecessors"]')).toHaveValue("1FS+1");
  await action(page, "Undo").click();
  await expect(row(page, "Package")).toHaveText("2");
  await expect(warning).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks)).toEqual(tasks);
});

test("indent stays within the current WBS group and preserves the plan when there is no previous sibling", async ({ page }, testInfo) => {
  const task = (id, order, parentId = null, predecessors = []) => ({
    id, name: id, order, parentId, predecessors, startDate: "2027-04-01", duration: 1, progress: 0,
  });
  const tasks = [
    task("A", 0), task("A1", 0, "A"),
    task("B", 1, null, [{ id: "A", type: "FS", lag: 0 }]),
    task("B1", 0, "B"), task("B2", 1, "B"), task("B3", 2, "B"),
  ];
  await load(page, tasks);
  await expect(row(page, "B1")).toHaveText("2.1");
  await name(page, "B1").press("Tab");
  await expect(row(page, "B1")).toHaveText("2.1");
  await action(page, "Indent").click();
  await expect(row(page, "B1")).toHaveText("2.1");
  await expect(action(page, "Undo")).toBeDisabled();
  await expect(row(page, "A1")).toHaveText("1.1");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("pm_project")).tasks);
  expect((await stored()).find(t => t.id === "B1").parentId).toBe("B");
  await testInfo.attach("first-child-stays-in-group", { body: await page.screenshot(), contentType: "image/png" });

  await name(page, "B2").press("Tab");
  await expect(row(page, "B2")).toHaveText("2.1.1");
  // Skip the visible descendants of B1 to find the actual preceding sibling.
  await row(page, "B3").click();
  await action(page, "Indent").click();
  await expect(row(page, "B3")).toHaveText("2.1.2");
  await action(page, "Undo").click();
  await expect(row(page, "B3")).toHaveText("2.2");
  await action(page, "Redo").click();
  await expect(row(page, "B3")).toHaveText("2.1.2");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await page.reload();
  await expect(row(page, "B3")).toHaveText("2.1.2");
  expect((await stored()).find(t => t.id === "B").predecessors).toEqual(tasks[2].predecessors);
});

test("deleting a collapsed group identifies the row, hidden tasks and dependencies before committing", async ({ page }, testInfo) => {
  const fs = id => ({ id, type: "FS", lag: 0 });
  const task = (id, order, parentId = null) => ({ id, name: id, parentId, order, startDate: "2027-04-01", duration: 1 });
  const tasks = [
    { ...task("one", 0), name: "Phase" }, { ...task("two", 1), name: "Phase" },
    task("part", 0, "two"), task("work", 0, "part"),
    { ...task("build", 2), predecessors: [fs("one"), fs("work")] },
    { ...task("review", 3), recurrence: { frequency: "daily", interval: 1, endDate: "2027-04-02" },
      predecessors: [fs("part")], occurrenceOverrides: {
        "2027-04-01": { progress: 50, predecessors: [fs("two")] },
        "2027-04-05": { skipped: true, predecessors: [fs("work")] },
      } },
  ];
  await load(page, tasks);
  const remove = async id => {
    await row(page, id).click();
    await action(page, "Delete").first().click();
  };
  const dialog = page.getByRole("dialog");
  await remove("one");
  await expect(dialog).toContainText('Delete WBS 1 "Phase"?');
  await expect(dialog).toContainText("1 saved dependency from 1 remaining task");
  await expect(dialog).not.toContainText("subtask");
  await action(dialog, "Cancel").click();
  await name(page, "two").locator("..").getByRole("button").click();
  await expect(row(page, "work")).toHaveCount(0);
  await remove("two");
  await expect(dialog).toContainText('Delete WBS 2 "Phase"?');
  await expect(dialog).toContainText("2 subtasks");
  await expect(dialog).toContainText("4 saved dependencies from 2 remaining tasks");
  await testInfo.attach("deletion-impact.png", { body: await page.screenshot(), contentType: "image/png" });
  await action(dialog, "Delete").click();
  const stored = () => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks);
  await expect.poll(async () => (await stored()).length).toBe(3);
  const [one, build, review] = await stored();
  expect(one).toEqual(tasks[0]);
  expect(build.predecessors).toEqual([fs("one")]);
  expect(review.predecessors).toEqual([]);
  expect(review.occurrenceOverrides).toEqual({
    "2027-04-01": { progress: 50, predecessors: [] },
    "2027-04-05": { skipped: true, predecessors: [] },
  });
  await action(page, "Undo").click();
  await expect.poll(stored).toEqual(tasks);
});

test("folding a WBS group clears its hidden target before toolbar edits", async ({ page }) => {
  const tasks = [
    { id: "source", parentId: null, name: "New value" },
    { id: "group", parentId: null, name: "Group" },
    { id: "inside", parentId: "group", name: "Section" },
    { id: "child", parentId: "inside", name: "Keep me" },
  ].map((t, order) => ({ ...t, order, startDate: "2027-04-01", duration: 1, progress: 0, predecessors: [] }));
  await load(page, tasks);
  await name(page, "source").click();
  await action(page, "Copy").click();
  await name(page, "child").click();
  const paste = action(page, "Paste");
  await expect(paste).toBeEnabled();
  const toggle = name(page, "group").locator("..").getByRole("button");
  await toggle.click();
  await expect(row(page, "child")).toHaveCount(0);
  await expect(paste).toBeDisabled();
  await expect(action(page, "Copy")).toBeDisabled();
  await expect(action(page, "Delete").first()).toBeDisabled();
  await toggle.click();
  await expect(name(page, "child")).toHaveValue("Keep me");
  await expect(paste).toBeDisabled();
  await name(page, "child").click();
  await paste.click();
  await expect(name(page, "child")).toHaveValue("New value");
  await action(page, "Undo").click();
  await expect(name(page, "child")).toHaveValue("Keep me");
});
