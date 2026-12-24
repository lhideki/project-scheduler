import { test, expect } from "@playwright/test";

const file = new URL("../../project_scheduler.html", import.meta.url).href;
const status = page => page.getByTestId("save-status");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const nameCell = page => page.locator('[data-wbs-cell="design:name"]');
const stored = {
  pm_project: JSON.stringify({
    projectName: "Synthetic plan",
    tasks: [{ id: "design", name: "Saved design", order: 0, parentId: null, duration: 3, startDate: "2027-04-05" }],
    resources: [], sprints: [], levelingOn: false, calendarExceptions: [],
  }),
  pm_versions: JSON.stringify([{ id: "v1", name: "Previous snapshot", createdAt: 1, tasks: [] }]),
};

// The browser can expose an empty file: store for a single document. Simulate
// that read boundary, leaving pageswap, session storage and navigation real.
function showStore(page, data) {
  return page.addInitScript(pair => {
    const values = new Map(Object.entries(pair));
    window.__fileWrites = [];
    Object.defineProperty(window, "localStorage", { value: {
      getItem: key => values.get(key) ?? null,
      setItem(key, raw) { window.__fileWrites.push(key); values.set(key, raw); },
      removeItem: key => values.delete(key),
    } });
  }, data);
}

async function open(page, url = file) {
  const visible = await showStore(page, stored);
  await page.goto(url);
  await visible.dispose();
  await expect(nameCell(page)).toHaveValue("Saved design");
  await expect(status(page)).toHaveText("Saved in this browser");
}

async function reloadFromWarning(page) {
  const navigation = page.waitForEvent("framenavigated", frame => frame === page.mainFrame());
  await button(page, "Reload this page").click();
  await navigation;
  await page.waitForLoadState();
}

test("a local HTML offers a safe reload before a temporarily missing plan can be replaced by the sample", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page);
  const hidden = await showStore(page, {});
  await page.reload();
  const warning = page.getByRole("alert");
  await expect(warning).toContainText("saved plan");
  await expect(page.locator("[data-wbs-cell]")).toHaveCount(0);
  await expect(button(page, "View the sample plan")).toBeInViewport({ ratio: 1 });
  await testInfo.attach("saved-file-reload.png", { body: await page.screenshot(), contentType: "image/png" });
  await reloadFromWarning(page);
  await expect(warning).toContainText("saved plan");
  expect(await page.evaluate(() => window.__fileWrites)).toEqual([]);
  await hidden.dispose();
  await showStore(page, stored);
  await reloadFromWarning(page);
  await expect(nameCell(page)).toHaveValue("Saved design");
  await expect(status(page)).toHaveText("Saved in this browser");
  await expect(page.getByRole("option", { name: "Previous snapshot" })).toHaveCount(1);
  await expect(warning).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("pm_saved_file_reload_v1"))).toBeNull();
});

test("deliberately viewing the sample makes no writes until it is edited", async ({ page }) => {
  await open(page);
  await showStore(page, {});
  await page.reload();
  await button(page, "View the sample plan").click();
  await expect(status(page)).toContainText("Sample plan");
  expect(await page.evaluate(() => window.__fileWrites)).toEqual([]);
  await page.locator('[data-wbs-cell$=":name"]').first().fill("First edit");
  await expect(status(page)).toHaveText("Saved in this browser");
  expect(await page.evaluate(() => window.__fileWrites)).toEqual(["pm_project", "pm_versions"]);
});

test("an ordinary page reload never stores a direct-file hint", async ({ page }) => {
  await open(page, "/project_scheduler.html");
  await showStore(page, stored);
  await page.addInitScript(() => { window.__hint = sessionStorage.getItem("pm_saved_file_reload_v1"); });
  await page.reload();
  await expect(nameCell(page)).toHaveValue("Saved design");
  expect(await page.evaluate(() => window.__hint)).toBeNull();
});
