import { test, expect } from "@playwright/test";

for (const width of [390, 1040]) {
  test("a scrollable legend keeps the network and dependency editor reachable at " + width + "px", async ({ page }, testInfo) => {
    const count = width === 390 ? 46 : 160;
    await page.setViewportSize({ width, height: 770 });
    await page.addInitScript(count => {
      const tasks = Array.from({ length: count }, (_, order) => ({
        id: "t" + order, name: "Workstream " + order, order, parentId: null,
        duration: 1, startDate: "2027-04-01",
        predecessors: order === 1 ? [{ id: "t0", type: "FS", lag: 0 }] : [],
      }));
      tasks[count - 2].name = "Long".repeat(35);
      localStorage.pm_project = JSON.stringify({ tasks, resources: [], sprints: [], calendarExceptions: [], levelingOn: false });
      localStorage.pm_versions = "[]";
    }, count);
    await page.goto("/project_scheduler.html");
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    const original = await page.evaluate(() => JSON.parse(localStorage.pm_project));
    await page.getByRole("button", { name: "Network", exact: true }).click();
    const edge = page.locator('[data-network-from="t0"][data-network-to="t1"]');
    const legend = page.getByRole("region", { name: "Network legend", exact: true });
    const tidy = page.getByRole("button", { name: "Auto layout", exact: true });
    await expect(edge).toBeInViewport();
    const hit = await edge.evaluate(g => {
      const r = g.getBoundingClientRect();
      return g.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    });
    expect(hit).toBe(true);
    await expect(legend).toBeVisible();
    await expect(tidy).toBeInViewport();
    await testInfo.attach("network-legend-" + width, { body: await page.screenshot(), contentType: "image/png" });
    const last = legend.getByText("Workstream " + (count - 1), { exact: true });
    await expect(last).not.toBeInViewport();
    await legend.focus();
    await legend.press("End");
    await expect(last).toBeInViewport();
    expect(await legend.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(tidy).toBeInViewport();
    await edge.click();
    const editor = page.locator("[data-network-edge-editor]");
    await expect(editor).toBeInViewport();
    await editor.getByRole("button", { name: "Close" }).click();
    await expect(tidy).toBeInViewport();
    expect(await page.evaluate(() => JSON.parse(localStorage.pm_project))).toEqual(original);
  });
}
