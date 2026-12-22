import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("deleting an assignee and a sprint unassigns tasks across Undo, Redo and export, preserving saved versions", async ({ page }) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const task = { startDate: "2027-04-01", parentId: null, progress: 0, duration: 2, predecessors: [] };
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [
        { ...task, id: "a", name: "First", order: 0, assigneeId: "old", sprintIds: ["old", "keep"] },
        { ...task, id: "b", name: "Second", order: 1, assigneeId: "keep", sprintIds: ["keep"] },
      ],
      resources: ["old", "keep"].map(id => ({ id, name: id, weeklyCapacity: 5, monthlyCapacity: 20 })),
      sprints: ["old", "keep"].map((id, order) => ({
        id, name: id, order, startDate: order ? "2027-04-06" : "2027-04-01", endDate: order ? "2027-04-09" : "2027-04-05",
      })),
      levelingOn: true, calendarExceptions: [],
    }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  const button = name => page.getByRole("button", { name, exact: true });
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const edit = async (id, name) => {
    const input = page.locator(`[data-wbs-cell="${id}:name"]`);
    await input.fill(name);
    await input.blur();
  };
  const verify = async (first, second) => {
    await saved();
    const current = await page.evaluate(() => JSON.parse(localStorage.pm_project));
    expect(current.tasks).toMatchObject([
      { name: first, assigneeId: null, sprintIds: ["keep"] },
      { name: second, assigneeId: "keep", sprintIds: ["keep"] },
    ]);
  };
  await button("Save version").click();
  await saved();
  const snapshot = await page.evaluate(() => JSON.parse(localStorage.pm_versions));
  await edit("a", "Changed");
  await edit("b", "More");
  await button("Undo").click();
  for (const name of [/^Resources/, /^Sprints/]) {
    await page.getByRole("button", { name }).click();
    const remove = page.locator("tr").filter({ has: page.locator('input[value="old"]') })
      .getByRole("button", { name: "Delete" });
    await remove.click();
    await button("Cancel").click();
    await expect(remove).toBeVisible();
    await remove.click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
    await expect(remove).toHaveCount(0);
  }
  await button("WBS / Gantt").click();
  await verify("Changed", "Second");
  await button("Undo").click();
  await verify("First", "Second");
  await button("Redo").click();
  await button("Redo").click();
  await verify("Changed", "More");
  await page.reload();
  await verify("Changed", "More");
  const download = page.waitForEvent("download");
  await button("Export").click();
  await page.getByRole("menuitem", { name: "Export JSON" }).click();
  const exported = JSON.parse(await readFile(await (await download).path(), "utf8"));
  expect(exported.tasks[0]).toMatchObject({ assigneeId: null, sprintIds: ["keep"] });
  expect(exported.versions).toEqual(snapshot);
  expect(exported.versions[0].rawTasks[0]).toMatchObject({ assigneeId: "old", sprintIds: ["old", "keep"] });
});
