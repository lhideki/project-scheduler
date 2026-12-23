import { test, expect } from "@playwright/test";

test("rejected numeric and image pastes leave WBS values intact through reload", async ({ context, page }, testInfo) => {
  await context.grantPermissions(["clipboard-write"]);
  await page.addInitScript(() => {
    if (localStorage.getItem("pm_project")) return;
    localStorage.setItem("pm_project", JSON.stringify({
      tasks: [{ id: "a", name: "Design", duration: 2, progress: 35, order: 0, parentId: null, startDate: "2027-04-01" }],
      resources: [], sprints: [], calendarExceptions: [], levelingOn: false,
    }));
  });
  await page.goto("/project_scheduler.html");
  const saved = () => expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const cell = key => page.locator(`[data-wbs-cell="a:${key}"]`);
  const stored = () => page.evaluate(() => JSON.parse(localStorage.pm_project));
  const paste = async key => {
    const input = cell(key);
    await input.focus();
    await input.press("Control+a");
    // A synthetic paste event doesn't run the browser's default insertion.
    await input.press("Control+v");
    await input.press("Tab");
  };
  const write = text => page.evaluate(value => navigator.clipboard.writeText(value), text);
  await saved();
  const original = await stored();
  for (const [column, text, value] of [["progress", "101", "35"], ["duration", "-2", "2"], ["progress", "%", "35"]]) {
    await write(text);
    await paste(column);
    await expect(page.getByText("Nothing to paste", { exact: true })).toBeVisible();
    await expect(cell(column)).toHaveValue(value);
  }

  await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 4;
    const image = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
  });
  for (const column of ["name", "progress", "startDate"]) await paste(column);
  await expect(cell("name")).toHaveValue("Design");
  await expect(cell("progress")).toHaveValue("35");
  await expect(cell("startDate")).toHaveValue("2027-04-01");
  await saved();
  await testInfo.attach("wbs-rejected-paste", { body: await page.screenshot(), contentType: "image/png" });
  await page.reload();
  await saved();
  expect(await stored()).toEqual(original);

  await write("82%");
  await paste("progress");
  await expect(cell("progress")).toHaveValue("82");
  await saved();
  expect((await stored()).tasks[0].progress).toBe(82);
});
