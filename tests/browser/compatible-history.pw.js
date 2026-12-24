import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const task = { id: "a", name: "Current", parentId: null, order: 0, startDate: "2027-04-01", duration: 1 };
const project = {
  projectName: "Example", tasks: [task], resources: [], sprints: [],
  calendarExceptions: [{ date: "2027-04-08", type: "holiday" }], levelingOn: false,
};
const old = { id: "old", name: "Legacy", createdAt: 1, tasks: [], hasFullSnapshot: false };
const saved = { ...old, id: "saved", name: "Valid", createdAt: 3, hasFullSnapshot: true,
  rawTasks: [{ ...task, name: "Previous" }], rawResources: [], rawSprints: [], rawLevelingOn: true };
const draft = { ...saved, id: "draft", name: "Unfinished", createdAt: 2, rawCalendarExceptions: [{ date: "", type: "holiday" }] };
const button = (p, name) => p.getByRole("button", { name, exact: true });
const ready = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
const stored = page => page.evaluate(() => JSON.parse(localStorage.pm_versions));
const action = p => button(p, "Export JSON with importable versions");
async function start(page, versions) {
  await page.addInitScript(({ project, versions }) => {
    if (localStorage.pm_project) return;
    localStorage.pm_project = JSON.stringify(project);
    localStorage.pm_versions = JSON.stringify(versions);
  }, { project, versions });
  await page.goto("/project_scheduler.html");
  await ready(page);
}
async function download(page, click) {
  const pending = page.waitForEvent("download");
  await click();
  const file = await pending;
  return { name: file.suggestedFilename(), data: JSON.parse(await readFile(await file.path(), "utf8")) };
}
async function exportJSON(page) {
  return download(page, async () => {
    await button(page, "Export").click();
    await page.getByRole("menuitem", { name: "Export JSON", exact: true }).click();
  });
}

test("copying importable versions is optional and keeps the complete backup and local history intact", async ({ page }, testInfo) => {
  await start(page, [saved, draft, old]);
  const before = await stored(page);
  const full = await exportJSON(page);
  expect(full.data.versions).toEqual(before);
  const notice = page.getByRole("alert", { name: "This JSON backup needs corrections before import" });
  await expect(notice).toContainText("versions[1].rawCalendarExceptions[0].date");
  await expect(notice).toContainText("Unfinished");
  await expect(notice).toContainText("2 versions");
  await expect(button(notice, "Export JSON without version history")).toBeVisible();
  await testInfo.attach("compatible-history", { body: await notice.screenshot(), contentType: "image/png" });
  const copy = await download(page, () => action(notice).click());
  await expect(page.getByText("Exported a separate JSON with 2 of 3 versions", { exact: true })).toBeVisible();
  expect(copy.name).toMatch(/^Example-compatible_\d{4}-\d{2}-\d{2}\.json$/);
  expect(copy.data).toEqual({ ...full.data, versions: [before[0], before[2]] });
  expect(await stored(page)).toEqual(before);
  await page.reload();
  await ready(page);
  expect(await stored(page)).toEqual(before);
  expect((await exportJSON(page)).data.versions).toEqual(before);
  const name = page.locator('[data-wbs-cell="a:name"]');
  await name.fill("Different edit");
  await expect(action(page)).toHaveCount(0);
  await name.blur();
  await ready(page);
  expect((await exportJSON(page)).data.tasks[0].name).toBe("Different edit");
  const updated = await download(page, () => action(page).click());
  expect(updated.data.tasks[0].name).toBe("Different edit");
});

test("a completely unfinished history offers only the original history-free option", async ({ page }) => {
  await start(page, [draft]);
  await exportJSON(page);
  const warning = page.getByRole("alert");
  await expect(button(warning, "Export JSON without version history")).toBeVisible();
  await expect(action(warning)).toHaveCount(0);
});

test("the separate history option stays out of HTML and invalid current-plan exports", async ({ page }) => {
  await start(page, [saved, draft]);
  await button(page, "Export").click();
  await page.getByRole("menuitem", { name: "Export shareable HTML", exact: true }).click();
  await expect(button(page.getByRole("alert"), "Export HTML without version history")).toBeVisible();
  await expect(action(page)).toHaveCount(0);
  await page.getByRole("button", { name: /^Calendar/ }).click();
  await page.locator('input[type="date"]').first().fill("");
  await ready(page);
  await exportJSON(page);
  await expect(page.getByRole("alert")).toContainText("calendarExceptions[0].date");
  await expect(action(page)).toHaveCount(0);
});

test("the notice and its choices remain reachable after the last tab scrolls a narrow page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await start(page, [saved, draft, old]);
  await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
  await page.getByRole("button", { name: /^バージョン/ }).first().click();
  await button(page, "書き出し").click();
  await download(page, () => page.getByRole("menuitem", { name: "JSON書き出し", exact: true }).click());
  const notice = page.getByRole("alert");
  await expect(notice).toContainText("Unfinished");
  await expect(notice).toBeInViewport({ ratio: 0.99 });
  const copy = button(notice, "読み込める履歴付きのJSONを別に書き出す");
  await expect(copy).toBeInViewport({ ratio: 0.99 });
  await expect(button(notice, "履歴なしでJSONを書き出す")).toBeInViewport({ ratio: 0.99 });
  expect((await download(page, () => copy.click())).data.versions.map(v => v.id)).toEqual(["saved", "old"]);
  await expect(page.getByText("履歴3件のうち2件を含む別のJSONを書き出しました", { exact: true })).toBeVisible();
});
