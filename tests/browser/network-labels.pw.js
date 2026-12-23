import { test, expect } from "@playwright/test";

test("a node and a second dependency at the same midpoint cannot hide an edge editor", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    const deps = [[], [], [{ id: "a", type: "FS", lag: 0 }, { id: "b", type: "FF", lag: 2 }], [{ id: "a", type: "SS", lag: 1 }]];
    const tasks = ["a", "b", "c", "d"].map((id, order) => ({
      id, order, name: id.toUpperCase(), parentId: null, duration: 1, startDate: "2027-04-01", predecessors: deps[order],
    }));
    localStorage.setItem("pm_project", JSON.stringify({ tasks, resources: [], sprints: [], calendarExceptions: [], levelingOn: false }));
  });
  const network = () => page.getByRole("button", { name: "Network", exact: true }).click();
  const edge = (from, to) => page.locator(`[data-network-from="${from}"][data-network-to="${to}"]`);
  const editor = page.locator("[data-network-edge-editor]");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const stored = () => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks);
  await page.goto("/project_scheduler.html");
  await saved();
  const expected = await stored();
  await network();
  await expect(page.locator("[data-network-edge]")).toHaveCount(3);
  await testInfo.attach("network-edges", { body: await page.screenshot(), contentType: "image/png" });

  // The center of A → C was inside B. A → D and B → C had identical centers.
  for (const [from, to, type] of [["a", "d", "SS"], ["b", "c", "FF"], ["a", "c", "FS"]]) {
    await edge(from, to).click();
    const select = editor.getByRole("combobox", { name: "Dependency type" });
    await expect(select).toHaveValue(type);
    if (type === "FS") await select.selectOption("SF");
    await editor.getByRole("button", { name: "Close", exact: true }).click();
  }
  await saved();
  await page.reload();
  await saved();
  expected[2].predecessors[0].type = "SF";
  expect(await stored()).toEqual(expected);
  await network();
  await expect(edge("a", "c").locator("text")).toHaveText("SF");
});
