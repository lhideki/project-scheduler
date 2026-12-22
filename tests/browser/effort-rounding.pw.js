import { test, expect } from "@playwright/test";

for (const method of ["WBS", "details", "paste"]) {
  test(`rounding effort at a decimal tie keeps the extra workday via ${method}`, async ({ page }, testInfo) => {
    await page.addInitScript(() => {
      if (localStorage.getItem("pm_project")) return;
      const task = { startDate: "2027-04-01", parentId: null, progress: 0, duration: 1, predecessors: [] };
      localStorage.setItem("pm_project", JSON.stringify({
        tasks: [
          { ...task, id: "a", name: "Design", order: 0, duration: 2 },
          { ...task, id: "b", name: "Build", order: 1, predecessors: [{ id: "a", type: "FS", lag: 0 }] },
        ],
        resources: [], sprints: [], levelingOn: false, calendarExceptions: [],
      }));
      localStorage.setItem("pm_versions", "[]");
    });
    await page.goto("/project_scheduler.html");
    const duration = page.locator('[data-wbs-cell="a:duration"]');
    const successor = page.locator('[data-wbs-cell="b:startDate"]');
    const button = name => page.getByRole("button", { name, exact: true });
    if (method === "details") {
      await page.locator('[data-wbs-row-id="a"]').click();
      await button("Details").click();
      const input = page.getByRole("dialog").getByRole("spinbutton", { name: "Effort (person-days)" });
      await input.fill("1.005");
      await input.press("Tab");
      await page.keyboard.press("Escape");
    } else if (method === "paste") {
      await duration.click();
      await duration.evaluate(el => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "1.005");
        el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
      });
    } else {
      await duration.fill("1.005");
      await duration.press("Tab");
    }
    await expect(duration).toHaveValue("1.01");
    await button("Run auto-scheduling").click();
    await expect(successor).toHaveValue("2027-04-05");
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
    await page.reload();
    await expect(duration).toHaveValue("1.01");
    await expect(successor).toHaveValue("2027-04-05");
    if (method === "WBS") await testInfo.attach("effort-and-successor.png", { body: await page.screenshot(), contentType: "image/png" });
  });
}
