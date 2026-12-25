import { test, expect } from "@playwright/test";

const task = (id, order, extra = {}) => ({
  id, name: `Task ${id}`, parentId: null, order, duration: 2,
  startDate: "2026-10-06", progress: 0, predecessors: [], ...extra,
});
const cell = (page, id, column) => page.locator(`[data-wbs-cell="${id}:${column}"]`);
const rowNumber = (page, id) => page.locator(`[data-wbs-row-id="${id}"]`);
const dependency = page => cell(page, "d", "predecessors");

async function load(page, tasks, extra = {}) {
  await page.addInitScript(({ tasks, extra }) => {
    if (localStorage.getItem("pm_project") !== null) return;
    localStorage.setItem("pm_project", JSON.stringify({
      tasks, resources: [], sprints: [], calendarExceptions: [], levelingOn: false, ...extra,
    }));
    localStorage.setItem("pm_versions", "[]");
    localStorage.setItem("pm_ui_locale", JSON.stringify("en"));
  }, { tasks, extra });
  await page.goto("/project_scheduler.html");
  await expect(dependency(page)).toBeVisible();
}

async function invalidDraft(page, text) {
  await dependency(page).fill(text);
  await dependency(page).press("Tab");
  await expect(dependency(page)).toHaveAttribute("aria-invalid", "true");
}

async function expectSavedDeps(page, expected) {
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("pm_project")).tasks.find(task => task.id === "d").predecessors
  )).toEqual(expected);
}

async function reorderBefore(page, sourceId, targetId) {
  const handle = rowNumber(page, sourceId).locator("../..").getByTitle("Drag to reorder");
  await handle.scrollIntoViewIfNeeded();
  const source = await handle.boundingBox();
  const target = await rowNumber(page, targetId).boundingBox();
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(source.x + source.width / 2, target.y, { steps: 5 });
  await page.mouse.up();
}

const changes = [
  {
    name: "reorder", draft: "1FS, bad", expectedNo: "3", originalTargetNo: "2",
    act: async page => {
      await reorderBefore(page, "b", "a");
      await expect(rowNumber(page, "b")).toHaveText("1");
    },
    originalTarget: "a",
  },
  {
    name: "indent", draft: "2FS, bad", expectedNo: "2", originalTargetNo: "1.1",
    act: async page => {
      await cell(page, "b", "name").focus();
      await cell(page, "b", "name").press("Tab");
      await expect(rowNumber(page, "b")).toHaveText("1.1");
    },
    originalTarget: "b",
  },
  {
    name: "outdent", draft: "1.1FS, bad", expectedNo: "2", originalTargetNo: "4",
    initialParent: "a",
    act: async page => {
      await cell(page, "b", "name").focus();
      await cell(page, "b", "name").press("Shift+Tab");
      await expect(rowNumber(page, "b")).toHaveText("4");
    },
    originalTarget: "b",
  },
  {
    name: "delete", draft: "1FS, bad", expectedNo: "2",
    act: async page => {
      await rowNumber(page, "a").click();
      await page.getByRole("button", { name: "Delete", exact: true }).first().click();
      await page.getByRole("button", { name: "Cancel", exact: true }).waitFor();
      await page.getByRole("button", { name: "Delete", exact: true }).last().click();
      await expect(rowNumber(page, "a")).toHaveCount(0);
      await expect(rowNumber(page, "b")).toHaveText("1");
    },
  },
];

for (const change of changes) {
  for (const hasCommittedDeps of [false, true]) {
    test(`${change.name} discards an invalid dependency draft with ${hasCommittedDeps ? "existing" : "empty"} committed dependencies`, async ({ page }, testInfo) => {
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const committed = hasCommittedDeps ? [{ id: "c", type: "SS", lag: 1 }] : [];
      await load(page, [task("a", 0), task("b", 1, { parentId: change.initialParent || null }), task("c", 2), task("d", 3, { predecessors: committed })]);
      await invalidDraft(page, change.draft);
      await change.act(page);
      await expect(dependency(page)).toHaveValue(hasCommittedDeps ? `${change.expectedNo}SS+1` : "");
      await expect(dependency(page)).not.toHaveAttribute("aria-invalid");
      await expect(page.getByRole("alert")).toHaveCount(0);
      // Discarding stale text must not alter committed task IDs, even if its display stayed the same.
      await dependency(page).focus();
      await dependency(page).press("Tab");
      await expectSavedDeps(page, committed);
      if (change.name === "reorder" && hasCommittedDeps) {
        await page.screenshot({ path: testInfo.outputPath("dependency-draft-cleared-after-reorder.png") });
      }
      if (change.originalTarget) {
        // A fresh edit uses the new WBS number and still reaches the intended original task.
        await dependency(page).fill(`${change.originalTargetNo}FS`);
        await dependency(page).press("Tab");
        await expectSavedDeps(page, [{ id: change.originalTarget, type: "FS", lag: 0 }]);
      }
      expect(errors).toEqual([]);
    });
  }
}

test("reordering also discards an unblurred draft instead of committing it against new WBS bindings", async ({ page }) => {
  await load(page, [task("a", 0), task("b", 1), task("c", 2), task("d", 3)]);
  await dependency(page).fill("1FS");
  // The row grip prevents focus changes, so this draft has not been committed yet.
  await reorderBefore(page, "b", "a");
  await expect(rowNumber(page, "b")).toHaveText("1");
  await expect(dependency(page)).toHaveValue("");
  await dependency(page).press("Tab");
  await expectSavedDeps(page, []);
});

test("unchanged WBS bindings preserve invalid drafts through unrelated edits, recalculation and no-op reordering", async ({ page }) => {
  const committed = [{ id: "c", type: "SS", lag: 1 }];
  await load(page, [task("a", 0), task("b", 1), task("c", 2), task("d", 3, { predecessors: committed })]);
  await invalidDraft(page, "1FS, bad");
  await cell(page, "b", "name").fill("Renamed unrelated task");
  await cell(page, "b", "duration").fill("3");
  await cell(page, "b", "duration").press("Tab");
  await page.getByRole("button", { name: "Run auto-scheduling", exact: true }).click();
  await reorderBefore(page, "a", "a");
  await expect(rowNumber(page, "a")).toHaveText("1");
  await expect(dependency(page)).toHaveValue("1FS, bad");
  await expect(dependency(page)).toHaveAttribute("aria-invalid", "true");
  await expectSavedDeps(page, committed);
  await dependency(page).fill("1FS");
  await dependency(page).press("Tab");
  await expectSavedDeps(page, [{ id: "a", type: "FS", lag: 0 }]);
});

const button = (page, name) => page.getByRole("button", { name, exact: true });
const fsA = { id: "a", type: "FS", lag: 0 };
const plan = () => [
  task("a", 0, { startDate: "2027-04-01", duration: 7 }),
  task("b", 1, { startDate: "2027-04-01", duration: 1 }),
  task("c", 2, { startDate: "2027-04-01", predecessors: [fsA] }),
  task("d", 3, { startDate: "2027-04-01" }),
];

async function copyStructuredRow(page, id) {
  const row = rowNumber(page, id);
  await row.click();
  return row.evaluate(el => {
    const clipboardData = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }));
    return Object.fromEntries(clipboardData.types.map(type => [type, clipboardData.getData(type)]));
  });
}

async function pasteStructuredRow(locator, data) {
  await locator.click();
  return locator.evaluate((el, data) => {
    const clipboardData = new DataTransfer();
    for (const [type, value] of Object.entries(data)) clipboardData.setData(type, value);
    const event = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
    el.dispatchEvent(event);
    return event.defaultPrevented;
  }, data);
}

test("a protected recurring row rejects a different origin without clearing the dependency draft", async ({ page }, testInfo) => {
  const tasks = plan();
  tasks[3] = { ...tasks[3], startDate: "2027-04-05", predecessors: [fsA],
    recurrence: { frequency: "daily", interval: 1, endDate: "2027-04-06" } };
  await load(page, tasks);
  const copy = await copyStructuredRow(page, "c");
  await invalidDraft(page, "1SS+1, bad");
  expect(await pasteStructuredRow(dependency(page), copy)).toBe(true);
  await expect(page.getByText(/This paste was not applied/)).toBeVisible();
  await expect(dependency(page)).toHaveValue("1SS+1, bad");
  await expect(dependency(page)).toHaveAttribute("aria-invalid", "true");
  await expect(button(page, "Undo")).toBeDisabled();
  await expectSavedDeps(page, [fsA]);
  await testInfo.attach("preserved-dependency-draft.png", { body: await page.screenshot(), contentType: "image/png" });
  await dependency(page).fill("1SS+1");
  await dependency(page).press("Tab");
  await expectSavedDeps(page, [{ id: "a", type: "SS", lag: 1 }]);
  await button(page, "Undo").click();
  await expectSavedDeps(page, [fsA]);
});

test("structured row copies omit private notes and retain the same predecessor after reordering", async ({ page }) => {
  const tasks = plan();
  tasks[2].notes = "Hidden note for synthetic test";
  tasks[3].notes = "Destination note";
  await load(page, tasks);
  const copied = await copyStructuredRow(page, "c");
  expect(JSON.stringify(copied)).not.toContain(tasks[2].notes);
  expect(JSON.parse(copied["application/x-project-scheduler-wbs"])).toEqual({
    kind: "row", text: copied["text/plain"], copyId: expect.any(String),
  });
  await reorderBefore(page, "b", "a");
  expect(await pasteStructuredRow(rowNumber(page, "d"), copied)).toBe(true);
  await expectSavedDeps(page, [fsA]);
  await expect(dependency(page)).toHaveValue("2FS");
  const dest = await page.evaluate(() => JSON.parse(localStorage.pm_project).tasks.find(t => t.id === "d"));
  expect(dest).toMatchObject({ name: "Task c", notes: "Destination note" });
});

for (const method of ["toolbar", "keyboard"]) {
  test(`pasting a row on its own predecessor keeps the whole destination via ${method}`, async ({ page, context }, testInfo) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const tasks = plan();
    tasks[3].predecessors = [fsA];
    tasks[2].predecessors = [{ id: "d", type: "FS", lag: 0 }];
    await load(page, tasks);
    const savedTask = () => page.evaluate(() => JSON.parse(localStorage.pm_project).tasks.find(t => t.id === "d"));
    await expectSavedDeps(page, [fsA]);
    const before = await savedTask();
    await rowNumber(page, "c").click();
    if (method === "toolbar") await button(page, "Copy").click();
    else await page.keyboard.press("Control+c");
    await rowNumber(page, "d").click();
    if (method === "toolbar") await button(page, "Paste").click();
    else await page.keyboard.press("Control+v");
    await expect(page.getByText(/The copied references/)).toBeVisible();
    await expect(cell(page, "d", "name")).toHaveValue("Task d");
    await expect(dependency(page)).toHaveValue("1FS");
    await expect(button(page, "Undo")).toBeDisabled();
    expect(await savedTask()).toEqual(before);
    await testInfo.attach("self-reference-" + method, { body: await page.screenshot(), contentType: "image/png" });
    await button(page, "Run auto-scheduling").click();
    await expect(cell(page, "d", "startDate")).toHaveValue("2027-04-12");
    await expectSavedDeps(page, [fsA]);
  });
}

test("a stale structured row leaves the whole target and dependency draft intact", async ({ page }) => {
  await load(page, plan());
  const copied = await copyStructuredRow(page, "c");
  await rowNumber(page, "a").click();
  await button(page, "Delete").first().click();
  await button(page.getByRole("dialog"), "Delete").click();
  await expect(rowNumber(page, "b")).toHaveText("1");
  await invalidDraft(page, "99FS");
  expect(await pasteStructuredRow(dependency(page), copied)).toBe(true);
  await expect(page.getByText(/The copied references/)).toBeVisible();
  await expect(dependency(page)).toHaveValue("99FS");
  await expect(dependency(page)).toHaveAttribute("aria-invalid", "true");
  await expect(cell(page, "d", "name")).toHaveValue("Task d");
  await expectSavedDeps(page, []);
  await button(page, "Undo").click();
  await expect(rowNumber(page, "a")).toHaveText("1");
});

test("toolbar paste follows the copied predecessor after renumbering, including auto-scheduling and undo", async ({ page }) => {
  await load(page, plan());
  const source = cell(page, "c", "predecessors");
  await source.click();
  await button(page, "Copy").click();
  await reorderBefore(page, "b", "a");
  await expect(source).toHaveValue("2FS");
  await dependency(page).click();
  await button(page, "Paste").click();
  await expect(dependency(page)).toHaveValue("2FS");
  await expectSavedDeps(page, [fsA]);
  await button(page, "Undo").click();
  await expectSavedDeps(page, []);
  await button(page, "Redo").click();
  await button(page, "Run auto-scheduling").click();
  await expect(cell(page, "d", "startDate")).toHaveValue("2027-04-12");
  await expectSavedDeps(page, [fsA]);
});

for (const source of ["toolbar", "keyboard then Resources"]) {
  test(`native paste keeps the copied predecessor after renumbering via ${source}`, async ({ page, context }, testInfo) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await load(page, plan());
    const input = cell(page, "c", "predecessors");
    await input.click();
    await input.press("End");
    if (source === "toolbar") {
      await button(page, "Copy").click();
      await expect(page.getByText("Copied the cell to the clipboard", { exact: true })).toBeVisible();
    } else {
      await page.keyboard.press("Control+c");
      await button(page, "Resources").click();
      await button(page, "WBS / Gantt").click();
    }
    await reorderBefore(page, "b", "a");
    await expect(input).toHaveValue("2FS");
    await dependency(page).click();
    await expect(button(page, "Paste")).toBeEnabled();
    await page.evaluate(() => {
      document.addEventListener("paste", event => {
        window.__copied = {
          text: event.clipboardData.getData("text/plain"),
          cell: event.clipboardData.getData("application/x-project-scheduler-wbs"),
        };
      }, { capture: true, once: true });
    });
    await page.keyboard.press("Control+v");
    await expect(dependency(page)).toHaveValue("2FS");
    const copied = await page.evaluate(() => window.__copied);
    expect(copied.text).toBe("1FS");
    expect(JSON.parse(copied.cell)).toEqual({ kind: "cell", column: "predecessors", text: "1FS", copyId: expect.any(String) });
    await dependency(page).press("Tab");
    await button(page, "Run auto-scheduling").click();
    await expect(cell(page, "d", "startDate")).toHaveValue("2027-04-12");
    await expectSavedDeps(page, [fsA]);
    await testInfo.attach("native-reference-paste.png", { body: await page.screenshot(), contentType: "image/png" });
  });
}

test("a plain-text-only clipboard explains how to keep the reference and leaves native editing intact", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await load(page, plan());
  await page.evaluate(() => { document.execCommand = () => false; });
  await cell(page, "c", "predecessors").click();
  await button(page, "Copy").click();
  await expect(page.getByText(/Only text was copied/)).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("1FS");
  await reorderBefore(page, "b", "a");
  await dependency(page).click();
  await button(page, "Paste").click();
  await expectSavedDeps(page, [fsA]);
  await dependency(page).selectText();
  await page.keyboard.press("Control+v");
  await expect(dependency(page)).toHaveValue("1FS");
  await dependency(page).press("Tab");
  await expectSavedDeps(page, [{ ...fsA, id: "b" }]);
});

test("a copied dependency with a deleted predecessor cannot pick up its old number or clear the destination", async ({ page }) => {
  const tasks = plan();
  const original = [{ id: "b", type: "SS", lag: 1 }];
  tasks[3].predecessors = original;
  await load(page, tasks);
  await cell(page, "c", "predecessors").click();
  await button(page, "Copy").click();
  await rowNumber(page, "a").click();
  await button(page, "Delete").first().click();
  await button(page.getByRole("dialog"), "Delete").click();
  await expect(rowNumber(page, "b")).toHaveText("1");
  await rowNumber(page, "d").click();
  await button(page, "Paste").click();
  await expect(page.getByText(/The copied references/)).toBeVisible();
  await expectSavedDeps(page, original);
  await button(page, "Undo").click();
  await expect(rowNumber(page, "a")).toHaveText("1");
});

test("custom clipboard paste remaps only the copied reference and keeps the dependency draft editable", async ({ page }) => {
  await load(page, plan());
  const source = cell(page, "c", "predecessors");
  await source.click();
  const copied = await source.evaluate(el => {
    const clipboardData = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }));
    return Object.fromEntries(clipboardData.types.map(type => [type, clipboardData.getData(type)]));
  });
  expect(copied["text/plain"]).toBe("1FS");
  expect(JSON.parse(copied["application/x-project-scheduler-wbs"])).not.toHaveProperty("reference");
  await reorderBefore(page, "b", "a");
  // An ID-bearing cell must not merge with adjacent digits into another valid task number.
  for (const [draft, key] of [["2", "End"], ["1FS", "Home"]]) {
    await dependency(page).fill(draft);
    await dependency(page).press(key);
    await dependency(page).evaluate((el, copied) => {
      const clipboardData = new DataTransfer();
      for (const [type, value] of Object.entries(copied)) clipboardData.setData(type, value);
      el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
    }, copied);
    await expect(dependency(page)).toHaveValue(draft);
  }
  await dependency(page).fill("1SS, ");
  await dependency(page).press("End");
  // Plain text remains native even if identical to the last cell copied in the app.
  expect(await dependency(page).evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "1FS");
    return el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  })).toBe(true);
  await dependency(page).evaluate((el, copied) => {
    const clipboardData = new DataTransfer();
    for (const [type, value] of Object.entries(copied)) clipboardData.setData(type, value);
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  }, copied);
  await expect(dependency(page)).toHaveValue("1SS, 2FS");
  await expectSavedDeps(page, []);
  await dependency(page).press("Tab");
  await expectSavedDeps(page, [{ id: "b", type: "SS", lag: 0 }, fsA]);
});

test("a plain external paste onto a row does not reuse the last copied reference", async ({ page }) => {
  await load(page, plan());
  await cell(page, "c", "predecessors").click();
  await button(page, "Copy").click();
  await reorderBefore(page, "b", "a");
  await rowNumber(page, "d").click();
  await rowNumber(page, "d").evaluate(el => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "1FS");
    el.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  });
  await expectSavedDeps(page, []);
  await expect(cell(page, "d", "name")).toHaveValue("1FS");
});

test("importing another project with identical task IDs clears the old reference clipboard", async ({ page }) => {
  await load(page, plan());
  await cell(page, "c", "predecessors").click();
  await button(page, "Copy").click();
  await expect(button(page, "Paste")).toBeEnabled();
  await button(page, "Resources").click();
  const replacement = plan();
  replacement[0].name = "New project";
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
    name: "replacement.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({
      schemaVersion: 1, exportedAt: "2027-04-01T03:00:00.000Z", tasks: replacement, resources: [], sprints: [], versions: [],
    })),
  });
  await button(page.getByRole("dialog"), "Import").click();
  await button(page, "WBS / Gantt").click();
  await expect(cell(page, "a", "name")).toHaveValue("New project");
  await dependency(page).click();
  await expect(button(page, "Paste")).toBeDisabled();
  await page.keyboard.press("Control+v");
  await expect(page.getByText(/The copied references/)).toBeVisible();
  await expect(dependency(page)).toHaveValue("");
  await expectSavedDeps(page, []);
});

test("same-name resources and sprints keep their copied IDs and sprint floor when pasted onto a row", async ({ page }) => {
  const tasks = plan();
  Object.assign(tasks[2], { assigneeId: "r2", sprintIds: ["s2"] });
  await load(page, tasks, {
    resources: ["r1", "r2"].map(id => ({ id, name: "Team", weeklyCapacity: 5, monthlyCapacity: 20 })),
    sprints: [
      { id: "s1", name: "Sprint", startDate: "2027-04-01", endDate: "2027-04-09", order: 1 },
      { id: "s2", name: "Sprint", startDate: "2027-04-12", endDate: "2027-04-16", order: 2 },
    ],
  });
  for (const column of ["assignee", "sprint"]) {
    await cell(page, "c", column).focus();
    await button(page, "Copy").click();
    await rowNumber(page, "d").click();
    await button(page, "Paste").click();
  }
  await button(page, "Run auto-scheduling").click();
  await expect(cell(page, "d", "assignee")).toHaveValue("r2");
  await expect(cell(page, "d", "startDate")).toHaveValue("2027-04-12");
  await expect.poll(() => page.evaluate(() =>
    JSON.parse(localStorage.getItem("pm_project")).tasks.find(t => t.id === "d").sprintIds
  )).toEqual(["s2"]);
});

test("external TSV cannot silently drop a self reference and replace the rest of the row", async ({ page }, testInfo) => {
  const tasks = plan();
  tasks[3].predecessors = [fsA];
  await load(page, tasks);
  await expectSavedDeps(page, [fsA]);
  for (const deps of ["4FS, 2SS", "4FS"]) {
    const tsv = "Changed\t2027-04-01\t1\t\t\t0\t" + deps;
    expect(await pasteStructuredRow(cell(page, "d", "name"), { "text/plain": tsv })).toBe(true);
    await expect(cell(page, "d", "name")).toHaveValue("Task d");
    await expect(dependency(page)).toHaveValue("1FS");
    await expect(page.getByText(/The copied references/)).toBeVisible();
    await expect(button(page, "Undo")).toBeDisabled();
    await expectSavedDeps(page, [fsA]);
  }
  await testInfo.attach("external-tsv-self", { body: await page.screenshot(), contentType: "image/png" });
  await button(page, "Run auto-scheduling").click();
  await expect(cell(page, "d", "startDate")).toHaveValue("2027-04-12");
});

test("the dependency draft survives a rejected TSV but a valid row can still replace it", async ({ page }) => {
  const tasks = plan();
  tasks[3].predecessors = [fsA];
  await load(page, tasks, {
    resources: ["r1", "r2"].map(id => ({ id, name: "Team", weeklyCapacity: 5, monthlyCapacity: 20 })),
  });
  await invalidDraft(page, "2SS, bad");
  const paste = (assignee, deps) => pasteStructuredRow(dependency(page), {
    "text/plain": ["Changed", "2027-04-01", "1", assignee, "", "0", deps].join("\t"),
  });
  for (const [assignee, deps] of [["Team", "2SS"], ["r2", "4FS, 2SS"]]) {
    expect(await paste(assignee, deps)).toBe(true);
    await expect(dependency(page)).toHaveValue("2SS, bad");
    await expect(dependency(page)).toHaveAttribute("aria-invalid", "true");
    await expect(button(page, "Undo")).toBeDisabled();
    await expectSavedDeps(page, [fsA]);
  }
  expect(await paste("r2", "2SS")).toBe(true);
  await expect(dependency(page)).toHaveValue("2SS");
  await expect(dependency(page)).not.toHaveAttribute("aria-invalid");
  await expectSavedDeps(page, [{ id: "b", type: "SS", lag: 0 }]);
  await expect(cell(page, "d", "name")).toHaveValue("Changed");
});

test("a toolbar row copy followed by Resources and native paste keeps the predecessor after renumbering", async ({ page, context }, testInfo) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const tasks = plan();
  tasks[2].notes = "Private source note";
  tasks[3].notes = "Destination note";
  await load(page, tasks);
  await rowNumber(page, "c").click();
  await button(page, "Copy").click();
  await expect(page.getByText("Copied the row to the clipboard", { exact: true })).toBeVisible();
  await button(page, "Resources").click();
  await button(page, "WBS / Gantt").click();
  await reorderBefore(page, "b", "a");
  await rowNumber(page, "d").click();
  await page.keyboard.press("Control+v");
  await expect(cell(page, "d", "name")).toHaveValue("Task c");
  await button(page, "Run auto-scheduling").click();
  await expect(cell(page, "d", "startDate")).toHaveValue("2027-04-12");
  await expect(dependency(page)).toHaveValue("2FS");
  await expectSavedDeps(page, [fsA]);
  await testInfo.attach("row-after-view-change", { body: await page.screenshot(), contentType: "image/png" });
  await page.reload();
  await expectSavedDeps(page, [fsA]);
  const result = await page.evaluate(() => JSON.parse(localStorage.pm_project).tasks.find(t => t.id === "d"));
  expect(result).toMatchObject({ name: "Task c", notes: "Destination note", startDate: "2027-04-12" });
});

test("keyboard row copy survives a view change and is cleared by importing a different plan", async ({ page }) => {
  await load(page, plan());
  const copy = await copyStructuredRow(page, "c");
  await button(page, "Resources").click();
  await button(page, "WBS / Gantt").click();
  await rowNumber(page, "d").click();
  await expect(button(page, "Paste")).toBeEnabled();
  await button(page, "Paste").click();
  await expectSavedDeps(page, [fsA]);
  const replacement = plan();
  replacement[0].name = "Different task with the same ID";
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
    name: "replacement.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ schemaVersion: 1, exportedAt: "2027-04-01T03:00:00.000Z", tasks: replacement, resources: [], sprints: [], versions: [] })),
  });
  await button(page.getByRole("dialog"), "Import").click();
  await expect(cell(page, "a", "name")).toHaveValue(replacement[0].name);
  await expect(button(page, "Paste")).toBeDisabled();
  await invalidDraft(page, "99FS");
  expect(await pasteStructuredRow(dependency(page), copy)).toBe(true);
  await expect(page.getByText(/The copied references/)).toBeVisible();
  await expect(dependency(page)).toHaveValue("99FS");
  await expect(cell(page, "d", "name")).toHaveValue("Task d");
  await expectSavedDeps(page, []);
});

test("a text-only clipboard retains a row's actual IDs for toolbar paste across view changes", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await load(page, plan());
  await page.evaluate(() => { document.execCommand = () => false; });
  await rowNumber(page, "c").click();
  await button(page, "Copy").click();
  await expect(page.getByText(/Only text was copied/)).toBeVisible();
  await button(page, "Resources").click();
  await button(page, "WBS / Gantt").click();
  await reorderBefore(page, "b", "a");
  await rowNumber(page, "d").click();
  await button(page, "Paste").click();
  await expectSavedDeps(page, [fsA]);
  await expect(dependency(page)).toHaveValue("2FS");
});

test("plain TSV uses current row numbers while a 1.5.4 structured row retains the original IDs", async ({ page }) => {
  await load(page, plan());
  const copy = await copyStructuredRow(page, "c");
  await reorderBefore(page, "b", "a");
  const text = copy["text/plain"];
  const dest = rowNumber(page, "d");
  expect(await pasteStructuredRow(dest, { "text/plain": text })).toBe(true);
  await expectSavedDeps(page, [{ ...fsA, id: "b" }]);
  await expect(dependency(page)).toHaveValue("1FS");

  const legacy = {
    kind: "row", text, hasChildren: false,
    task: {
      name: "Task c", startDate: "2027-04-01", duration: 2, assigneeId: null,
      progress: 0, sprintIds: [], predecessors: [fsA],
    },
  };
  expect(await pasteStructuredRow(dest, {
    "text/plain": text, "application/x-project-scheduler-wbs": JSON.stringify(legacy),
  })).toBe(true);
  await expectSavedDeps(page, [fsA]);
  await expect(dependency(page)).toHaveValue("2FS");
});
