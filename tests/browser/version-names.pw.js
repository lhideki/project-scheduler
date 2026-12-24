import { test, expect } from "@playwright/test";

const task = { id: "a", name: "Review", order: 0, parentId: null, startDate: "2027-04-01", duration: 6 };
const plan = { projectName: "Example", tasks: [task], resources: [], sprints: [], calendarExceptions: [], levelingOn: false };
function saved(id, name, duration, schedFinish) {
  return {
    id, name, createdAt: Date.UTC(2027, 3, 1, 12), hasFullSnapshot: true,
    tasks: [{ ...task, duration, schedStart: task.startDate, schedFinish }],
    rawTasks: [{ ...task, duration }], rawResources: [], rawSprints: [], rawCalendarExceptions: [], rawLevelingOn: false,
  };
}
async function open(page, versions) {
  await page.addInitScript(({ plan, versions }) => {
    if (localStorage.pm_project) return;
    localStorage.pm_ui_locale = JSON.stringify("en");
    localStorage.pm_project = JSON.stringify(plan);
    localStorage.pm_versions = JSON.stringify(versions);
  }, { plan, versions });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
}
const history = page => page.evaluate(() => JSON.parse(localStorage.pm_versions));
const button = (page, name) => page.getByRole("button", { name, exact: true });
const compare = page => page.getByRole("combobox", { name: /^Compare versions/ });
const openVersions = page => page.getByRole("button", { name: /^Versions/ }).click();

for (const method of ["WBS", "Versions"]) {
  test(method + " skips an existing default name after an older version is deleted", async ({ page }) => {
    await open(page, [saved("new", "Version 2", 3, "2027-04-05"), saved("old", "Version 1", 1, "2027-04-01")]);
    const [retained] = await history(page);
    await openVersions(page);
    await button(page.getByRole("row").last(), "Delete").click();
    await button(page.getByRole("dialog"), "Delete").click();
    await expect.poll(() => history(page)).toEqual([retained]);
    if (method === "WBS") {
      await button(page, "WBS / Gantt").click();
      await button(page, "Save version").click();
    } else {
      await button(page, "Save current schedule").click();
      await button(page, "WBS / Gantt").click();
    }
    await expect(compare(page).locator("option")).toHaveText(["No comparison", "Version 3", "Version 2"]);
    await expect.poll(async () => (await history(page)).length).toBe(2);
    const [latest, previous] = await history(page);
    expect(previous).toEqual(retained);
    expect(latest.name).toBe("Version 3");
    expect(latest.tasks[0].schedFinish).toBe("2027-04-08");
    await page.reload();
    await compare(page).selectOption({ label: "Version 2" });
    await expect(compare(page)).toHaveValue("new");
    await expect(page.locator('[data-baseline-row="a"]')).toContainText("04/05/2027");
  });
}

test("duplicate names and times stay distinct in comparisons and confirmations without rewriting raw versions", async ({ page }, testInfo) => {
  await open(page, [saved("later", "Approved", 6, "2027-04-08"), saved("earlier", "Approved", 3, "2027-04-05")]);
  const before = await history(page);
  const selector = compare(page);
  await expect(selector.locator("option")).toHaveText(["No comparison", "#1 · Approved", "#2 · Approved"]);
  for (const [label, finish] of [["#1 · Approved", "04/08/2027"], ["#2 · Approved", "04/05/2027"]]) {
    await selector.selectOption({ label });
    const row = page.locator('[data-baseline-row="a"]');
    await expect(row).toContainText(label);
    await expect(row).toContainText(finish);
  }
  await openVersions(page);
  const rows = page.getByRole("table").first().getByRole("row");
  for (let i = 1; i <= 2; i++) {
    const row = rows.nth(i);
    await expect(row.getByRole("textbox")).toHaveValue("Approved");
    await row.getByRole("checkbox", { name: "Compare \"#" + i + " · Approved\"" }).check();
    await expect(page.getByText("#" + i + " · Approved", { exact: true })).toBeVisible();
  }
  await testInfo.attach("same-name-versions.png", { body: await page.screenshot(), contentType: "image/png" });
  for (const [i, action] of [[1, /^Restore/], [2, /^Delete$/]]) {
    await rows.nth(i).getByRole("button", { name: action }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("#" + i + " · Approved");
    await button(dialog, "Cancel").click();
  }
  expect(await history(page)).toEqual(before);
  await button(page, "WBS / Gantt").click();
  await expect(selector).toHaveValue("earlier");
  await openVersions(page);
  await rows.nth(1).getByRole("textbox").fill("Revised");
  await button(page, "WBS / Gantt").click();
  await expect(selector).toHaveValue("earlier");
  await expect(selector.locator("option")).toHaveText(["No comparison", "Revised", "Approved"]);
  await expect.poll(() => history(page)).toEqual([{ ...before[0], name: "Revised" }, before[1]]);
});
