import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const undated = {
  tasks: [{ id: "a", name: "Undated", parentId: null, order: 0, duration: 1, predecessors: [] }],
  resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
};
const status = page => page.getByLabel("Status date (for the progress line and the today line)", { exact: true });
const pair = page => page.evaluate(() => [localStorage.getItem("pm_project"), localStorage.getItem("pm_versions")]);
const saved = page => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");

async function open(page, project = undated) {
  await page.clock.install({ time: new Date("2027-03-01T23:59:00Z") });
  await page.clock.pauseAt(new Date("2027-03-01T23:59:55Z"));
  await page.addInitScript(data => {
    if (!localStorage.getItem("pm_project")) localStorage.setItem("pm_project", JSON.stringify(data));
  }, project);
  await page.goto("/project_scheduler.html");
  await expect(status(page)).toHaveValue("2027-03-01");
  await page.clock.fastForward(1000);
  await saved(page);
}

async function snapshot(page) {
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await page.clock.fastForward(1000);
  await saved(page);
  return JSON.parse((await pair(page))[1])[0];
}

test.describe("UTC day boundary", () => {
  test.use({ timezoneId: "Asia/Tokyo" });

  test("a version saved after midnight uses the same fallback date as a fresh load", async ({ page }, testInfo) => {
    await open(page);
    const before = await pair(page);
    await page.clock.fastForward(5000);
    const idle = await status(page).inputValue();
    expect(await pair(page)).toEqual(before);
    const version = await snapshot(page);
    expect(version.tasks[0].schedStart).toBe("2027-03-02");
    expect(version.rawTasks[0].startDate).toBeUndefined();
    expect(idle).toBe("2027-03-02");
    await testInfo.attach("utc-rollover", { body: await page.screenshot(), contentType: "image/png" });
    await page.reload();
    await expect(status(page)).toHaveValue("2027-03-02");
    await page.clock.fastForward(1000);
    await saved(page);
    expect((await snapshot(page)).tasks).toEqual(version.tasks);
  });

  test("a suspended tab catches up on return and respects a manual status date and explicit start", async ({ page }) => {
    await open(page, { ...undated, tasks: [{ ...undated.tasks[0], startDate: "2027-03-11" }] });
    await page.clock.setSystemTime(new Date("2027-03-03T01:00:00Z"));
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(status(page)).toHaveValue("2027-03-03");
    await status(page).fill("2027-03-09");
    await page.clock.setSystemTime(new Date("2027-03-04T01:00:00Z"));
    await page.evaluate(() => window.dispatchEvent(new Event("pageshow")));
    await expect(status(page)).toHaveValue("2027-03-09");
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(status(page)).toHaveValue("2027-03-04");
    expect((await snapshot(page)).tasks[0].schedStart).toBe("2027-03-11");
  });

  test("the schedule in a shared HTML stays anchored to the export date", async ({ page }) => {
    await open(page);
    const before = await pair(page);
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export shareable HTML", exact: true }).click();
    const html = await readFile(await (await download).path(), "utf8");
    await page.route("**/shared.html", route => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("/shared.html");
    await expect(status(page)).toHaveValue("2027-03-01");
    await page.clock.fastForward(5000);
    await expect(status(page)).toHaveValue("2027-03-02");
    await page.getByRole("button", { name: "Save version", exact: true }).click();
    const json = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("menuitem", { name: "Export JSON", exact: true }).click();
    const data = JSON.parse(await readFile(await (await json).path(), "utf8"));
    expect(data.versions[0].tasks[0].schedStart).toBe("2027-03-01");
    expect(await pair(page)).toEqual(before);
  });
});
