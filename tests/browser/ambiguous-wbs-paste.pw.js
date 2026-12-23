import { test, expect } from "@playwright/test";

test("plain text cannot reassign a task by the first duplicate name or change its sprint floor", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [{
        id: "a", name: "Review", order: 0, parentId: null, progress: 0, duration: 1,
        startDate: "2027-04-01", assigneeId: "r2", sprintIds: ["s2"], predecessors: [],
      }],
      resources: ["r1", "r2"].map(id => ({ id, name: "Alex", weeklyCapacity: 5, monthlyCapacity: 20 })),
      sprints: [
        { id: "s1", name: "Release", startDate: "2027-04-20", endDate: "2027-04-21", order: 0 },
        { id: "s2", name: "Release", startDate: "2027-04-08", endDate: "2027-04-09", order: 1 },
        { id: "s3", name: "A, B", startDate: "2027-04-05", endDate: "2027-04-06", order: 2 },
        { id: "s4", name: "A", startDate: "2027-04-12", endDate: "2027-04-13", order: 3 },
        { id: "s5", name: "B", startDate: "2027-04-15", endDate: "2027-04-16", order: 4 },
      ],
      levelingOn: false, calendarExceptions: [],
    }));
    localStorage.setItem("pm_versions", "[]");
  });
  await page.goto("/project_scheduler.html");
  const cell = column => page.locator(`[data-wbs-cell="a:${column}"]`);
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const stored = () => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks[0]);
  const button = name => page.getByRole("button", { name, exact: true });
  async function paste(column, text) {
    await cell(column).focus();
    await cell(column).evaluate((el, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", value);
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    }, text);
  }
  await saved();
  const original = await stored();
  for (const [column, text] of [
    ["assignee", "Alex"],
    ["sprint", "Release"],
    ["sprint", "A, B"],
    ["name", "Changed\t2027-04-15\t3\tr1\tRelease\t80"],
  ]) {
    await paste(column, text);
    await expect(page.getByText(/More than one assignee or sprint matches/)).toBeVisible();
    await expect(button("Undo")).toBeDisabled();
    await saved();
    expect(await stored()).toEqual(original);
  }
  await testInfo.attach("ambiguous-paste", { body: await page.screenshot(), contentType: "image/png" });
  await button("Run auto-scheduling").click();
  await expect(cell("startDate")).toHaveValue("2027-04-08");
  await saved();
  await page.reload();
  await expect(cell("assignee")).toHaveValue("r2");
  expect(await stored()).toMatchObject({ name: "Review", sprintIds: ["s2"], startDate: "2027-04-08" });

  await paste("assignee", "r1");
  await paste("sprint", "s1");
  await saved();
  expect(await stored()).toMatchObject({ assigneeId: "r1", sprintIds: ["s1"] });
});
