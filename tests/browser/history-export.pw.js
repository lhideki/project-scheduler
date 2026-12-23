import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("sharing just the current plan omits previous projects without changing saved versions", async ({ page, context }, testInfo) => {
  const errors = [];
  context.on("weberror", e => errors.push(e.error().message));
  const priorNote = "SYNTHETIC_PRIOR_NOTE";
  const task = { id: "same", name: "Plan A", notes: priorNote, startDate: "2027-04-01", duration: 1, order: 0, parentId: null };
  const original = { projectName: "First", tasks: [task], resources: [], sprints: [], calendarExceptions: [], levelingOn: false };
  await page.addInitScript(plan => {
    localStorage.setItem("pm_project", JSON.stringify(plan));
    localStorage.setItem("pm_versions", "[]");
  }, original);
  await page.goto("/project_scheduler.html");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await saved();
  const menu = async () => page.getByRole("button", { name: "Export", exact: true }).click();
  const item = name => page.getByRole("menuitem", { name, exact: true });
  await menu();
  await expect(item("JSON without history")).toHaveCount(0);
  await expect(item("HTML without history")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await saved();
  const next = {
    ...original, schemaVersion: 1, exportedAt: "2027-04-01T00:00:00Z", projectName: "Second",
    tasks: [{ ...task, name: "Plan B", notes: "Current note" }], versions: [],
  };
  await page.locator('input[aria-label="Import"]').setInputFiles({
    name: "second.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(next)),
  });
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await saved();
  const stored = () => page.evaluate(() => [localStorage.pm_project, localStorage.pm_versions]);
  const before = await stored();
  expect(JSON.parse(before[1])[0].rawTasks[0].notes).toBe(priorNote);
  await menu();
  await expect(item("Export shareable HTML")).toHaveAccessibleDescription("Includes 1 saved version");
  await expect(item("Export JSON")).toHaveAccessibleDescription("Includes 1 saved version");
  await testInfo.attach("history-options", { body: await page.getByRole("menu").screenshot(), contentType: "image/png" });
  await page.keyboard.press("Escape");

  async function download(label, currentOnly) {
    await menu();
    const event = page.waitForEvent("download");
    await item(label).click();
    const file = await event;
    expect(file.suggestedFilename().includes("-current_")).toBe(currentOnly);
    const body = await readFile(await file.path(), "utf8");
    expect(body.includes(priorNote)).toBe(!currentOnly);
    return body;
  }
  const full = JSON.parse(await download("Export JSON", false));
  expect(full.versions).toHaveLength(1);
  const current = JSON.parse(await download("JSON without history", true));
  expect(current).toEqual({ ...full, versions: [], exportedAt: current.exportedAt });
  expect(current.tasks[0].notes).toBe("Current note");
  const html = await download("HTML without history", true);
  const viewer = await context.newPage();
  await viewer.route("**/shared.html", r => r.fulfill({ contentType: "text/html", body: html }));
  await viewer.goto("/shared.html");
  await expect(viewer.locator('[data-wbs-cell="same:name"]')).toHaveValue("Plan B");
  const embedded = JSON.parse(await viewer.locator("#project-scheduler-embedded").textContent());
  expect(embedded).toEqual({ ...current, exportedAt: embedded.exportedAt });
  await expect(viewer.getByRole("alert")).toHaveCount(0);
  await download("Export shareable HTML", false);
  expect(await stored()).toEqual(before);
  expect(errors).toEqual([]);
});

test("history options fit both languages when the toolbar wraps or the viewport changes", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    localStorage.setItem("pm_project", JSON.stringify({
      projectName: "October release plan", tasks: [], resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
    }));
    localStorage.setItem("pm_versions", JSON.stringify([1, 2].map(n => ({ id: "v" + n, name: "Version " + n, createdAt: n, tasks: [] }))));
  });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  for (const [lang, label, description, action] of [
    ["en", "Export", "Includes 2 saved versions", "HTML without history"],
    ["ja", "書き出し", "保存した履歴2件を含む", "履歴なしでHTMLを書き出す"],
  ]) {
    if (lang === "ja") await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: label, exact: true }).click();
    const menu = page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveCount(6);
    await expect(menu.getByRole("menuitem").first()).toHaveAccessibleDescription(description);
    await expect(menu.getByRole("menuitem", { name: action, exact: true })).toBeVisible();
    await expect(menu).toBeInViewport({ ratio: 1 });
    await testInfo.attach("mobile-history-" + lang, { body: await page.screenshot(), contentType: "image/png" });
    for (const [width, height] of [[1280, 720], [320, 568], [568, 320]]) {
      await page.setViewportSize({ width, height });
      await expect(menu).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press("Escape");
  }
});
