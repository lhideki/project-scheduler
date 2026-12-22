import { test, expect } from "@playwright/test";

const fixture = projectName => ({
  schemaVersion: 1, exportedAt: "2026-10-06T12:00:00.000Z", projectName,
  tasks: [{ id: "a", name: "Design", parentId: null, order: 0, startDate: "2026-10-01", duration: 2, predecessors: [] }],
  resources: [], sprints: [], versions: [], levelingOn: false, calendarExceptions: [],
});
const dependency = page => page.locator('[data-wbs-cell="a:predecessors"]');
const upload = (page, data) => page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
  name: "replacement.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(data)),
});
async function dirtyDependency(page) {
  await dependency(page).fill("99FS");
  await dependency(page).press("Tab");
  await expect(dependency(page)).toHaveAttribute("aria-invalid", "true");
}
async function cleanDependency(page) {
  await expect(dependency(page)).toHaveValue("");
  await expect(dependency(page)).not.toHaveAttribute("aria-invalid");
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
}

test("cancelled or invalid imports keep dependency drafts; a replacement clears drafts even with identical task data", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(data => {
    localStorage.setItem("pm_project", JSON.stringify(data));
    localStorage.setItem("pm_versions", "[]");
    localStorage.setItem("pm_ui_locale", JSON.stringify("en"));
  }, fixture("First plan"));
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await dirtyDependency(page);
  await upload(page, fixture("Cancelled plan"));
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dependency(page)).toHaveValue("99FS");
  await upload(page, { ...fixture("Invalid plan"), projectName: 12 });
  await expect(page.getByRole("alert").filter({ hasText: "projectName" })).toBeVisible();
  await expect(dependency(page)).toHaveValue("99FS");
  await upload(page, fixture("Replacement plan"));
  await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
  await expect(page.getByTestId("project-name")).toHaveText("Replacement plan");
  await cleanDependency(page);
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pm_project")).tasks[0].predecessors)).toEqual([]);
  expect(errors).toEqual([]);
});

test("linked reload clears same-ID dependency drafts without saving into the local project", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(({ local, linked }) => {
    localStorage.setItem("pm_project", JSON.stringify(local));
    localStorage.setItem("pm_versions", "[]");
    localStorage.setItem("pm_ui_locale", JSON.stringify("en"));
    window.showOpenFilePicker = async () => {
      const directory = await navigator.storage.getDirectory();
      const handle = await directory.getFileHandle("integration-linked.json", { create: true });
      const stream = await handle.createWritable();
      await stream.write(JSON.stringify(linked)); await stream.close();
      window.__integrationLinkedHandle = handle;
      return [handle];
    };
  }, { local: fixture("Local plan"), linked: fixture("Linked plan") });
  await page.goto("/project_scheduler.html?schedule=integration-draft-reset");
  await page.getByRole("button", { name: "Select JSON", exact: true }).click();
  await expect(page.getByTestId("project-name")).toHaveText("Linked plan");
  await dirtyDependency(page);
  await page.evaluate(async data => {
    const stream = await window.__integrationLinkedHandle.createWritable();
    await stream.write(JSON.stringify(data)); await stream.close();
  }, fixture("Reloaded linked plan"));
  await page.getByRole("button", { name: "Reload latest", exact: true }).click();
  await expect(page.getByTestId("project-name")).toHaveText("Reloaded linked plan");
  await cleanDependency(page);
  await expect(page.getByTestId("save-status")).toContainText("Automatic saving is off");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("pm_project")).projectName)).toBe("Local plan");
  expect(errors).toEqual([]);
});

// File handles are really stored in IndexedDB. Reopen them in a disposable
// regular profile, since incognito Chromium cannot reliably restore OPFS handles.
const linkedTest = test.extend({
  linkedPage: async ({ playwright, launchOptions, baseURL }, use) => {
    const context = await playwright.chromium.launchPersistentContext("", { ...launchOptions, baseURL, locale: "en-US" });
    try {
      const page = context.pages()[0] || await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await use(page);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  },
});

async function chooseReplacement(page) {
  await page.addInitScript(({ local, first, next }) => {
    if (!localStorage.pm_project) localStorage.pm_project = JSON.stringify(local);
    window.__requests = [];
    const picks = [["first.json", first], ["next.json", next], ["invalid.json", {}]];
    window.showOpenFilePicker = async () => {
      const [name, data] = picks.shift();
      const directory = await navigator.storage.getDirectory();
      const handle = await directory.getFileHandle(name, { create: true });
      const stream = await handle.createWritable();
      await stream.write(JSON.stringify(data));
      await stream.close();
      if (name === "next.json") {
        handle.queryPermission = async () => "prompt";
        handle.requestPermission = async () => {
          window.__requests.push(handle.name);
          return window.__deny ? "denied" : "granted";
        };
      }
      return [handle];
    };
  }, { local: fixture("Local"), first: fixture("First link"), next: fixture("New link") });
  await page.goto("/project_scheduler.html?schedule=permission-retry");
  await page.getByRole("button", { name: "Select JSON", exact: true }).click();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
  await page.getByRole("button", { name: "Select another JSON" }).click();
  await expect(page.getByText("Allow read access to next.json.")).toBeVisible();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
}

// Hold just one synthetic file read so a later UI operation can finish first.
async function pauseNextRead(page) {
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = async function () {
      File.prototype.text = read;
      const text = await read.call(this);
      await new Promise(resolve => { window.__releaseRead = resolve; });
      return text;
    };
  });
}
async function finishRead(page) {
  await page.evaluate(async () => {
    window.__releaseRead();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
}

linkedTest("an edit during linked selection keeps the current plan and the saved file association", async ({ linkedPage: page }, testInfo) => {
  await chooseReplacement(page);
  await pauseNextRead(page);
  await page.getByRole("button", { name: "Allow access" }).click();
  await page.waitForFunction(() => !!window.__releaseRead);
  const task = page.locator('[data-wbs-cell="a:name"]');
  await task.fill("Edited while opening");
  await finishRead(page);
  await expect(task).toHaveValue("Edited while opening");
  await expect(page.getByTestId("project-name")).toHaveText("First link");
  await expect(page.getByText(/Kept your edits/)).toBeVisible();
  await testInfo.attach("linked-unsaved-edit.png", { body: await page.screenshot(), contentType: "image/png" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(task).toHaveValue("Design");
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_project).projectName)).toBe("Local");
});

for (const latest of ["linked", "import"]) {
  test(`a slow JSON read cannot replace a newer ${latest} selection or reopen its prompt`, async ({ page }) => {
    await page.addInitScript(() => { window.showOpenFilePicker = undefined; });
    await page.goto("/project_scheduler.html?schedule=overlap");
    const link = name => page.locator('input[aria-label="Linked JSON file"]').setInputFiles({
      name: "linked.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture(name))),
    });
    await link("Original");
    const name = page.getByTestId("project-name");
    await expect(name).toHaveText("Original");
    await pauseNextRead(page);
    if (latest === "import") await link("Earlier");
    else await upload(page, fixture("Earlier"));
    await page.waitForFunction(() => !!window.__releaseRead);
    if (latest === "linked") await link("Later");
    else {
      await upload(page, fixture("Later"));
      await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    }
    await expect(name).toHaveText("Later");
    await finishRead(page);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(name).toHaveText("Later");
    await expect(page.getByRole("button", { name: "Select another JSON" })).toBeVisible();
    await link("Retried");
    await expect(name).toHaveText("Retried");
    expect(await page.evaluate(() => [localStorage.pm_project, localStorage.pm_versions])).toEqual([undefined, undefined]);
  });
}

linkedTest("Allow access opens and remembers the newly selected linked JSON", async ({ linkedPage: page }) => {
  await chooseReplacement(page);
  await page.getByRole("button", { name: "Allow access" }).click();
  await expect(page.getByTestId("project-name")).toHaveText("New link");
  expect(await page.evaluate(() => window.__requests)).toEqual(["next.json"]);
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText("New link");
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_project).projectName)).toBe("Local");
});

linkedTest("denied permissions and invalid replacements preserve the last valid association", async ({ linkedPage: page }) => {
  await chooseReplacement(page);
  await page.evaluate(() => { window.__deny = true; });
  await page.getByRole("button", { name: "Allow access" }).click();
  expect(await page.evaluate(() => window.__requests)).toEqual(["next.json"]);
  await page.getByRole("button", { name: "Select another JSON" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
});

linkedTest("a failed link write keeps the displayed JSON and explains which file may reopen", async ({ linkedPage: page }, testInfo) => {
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (handle, key) {
      if (this.name !== "file-handles") return put.call(this, handle, key);
      if (handle.name === "next.json" && !window.__failedHandle) {
        window.__failedHandle = handle;
        throw new DOMException("Synthetic link storage limit", "QuotaExceededError");
      }
      this.transaction.addEventListener("complete", () => { window.__savedFile = handle.name; });
      return put.call(this, handle, key);
    };
  });
  await chooseReplacement(page);
  await page.waitForFunction(() => window.__savedFile === "first.json");
  const allow = page.getByRole("button", { name: "Allow access" });
  await allow.click();
  const project = page.getByTestId("project-name");
  await expect(project).toHaveText("New link");
  const warning = page.getByRole("alert").filter({ hasText: "previous file" });
  await expect(warning).toContainText("next.json");
  await expect(page.getByText("Reloaded the linked JSON")).toHaveCount(0);
  await expect(page.getByText(/you will need to select the file again/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload latest" })).toHaveCount(0);
  await testInfo.attach("link-save-failure", { body: await page.screenshot(), contentType: "image/png" });

  const reopened = await page.context().newPage();
  await reopened.goto(page.url());
  await expect(reopened.getByTestId("project-name")).toHaveText("First link");
  await reopened.close();
  await page.getByRole("button", { name: "Resources", exact: true }).click();
  await expect(warning).toBeVisible();

  await page.evaluate(() => { window.showOpenFilePicker = async () => [window.__failedHandle]; });
  await page.getByRole("button", { name: "Select another JSON" }).click();
  await allow.click();
  await page.waitForFunction(() => window.__savedFile === "next.json");
  await expect(warning).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload latest" })).toBeVisible();
  await page.reload();
  await expect(project).toHaveText("New link");
  expect(await page.evaluate(() => JSON.parse(localStorage.pm_project).projectName)).toBe("Local");
});

linkedTest("an older link failure cannot put a warning on a later successful selection", async ({ linkedPage: page }) => {
  await chooseReplacement(page);
  // Delay just the next database open. All reads and the succeeding save use real IndexedDB.
  await page.evaluate(() => {
    const open = indexedDB.open;
    indexedDB.open = function (...args) {
      if (args[0] !== "project-scheduler-linked-files") return open.apply(this, args);
      indexedDB.open = open;
      const request = { error: new Error("Synthetic delayed storage failure") };
      window.__rejectLink = () => request.onerror();
      return request;
    };
  });
  await page.getByRole("button", { name: "Allow access" }).click();
  const pending = page.getByRole("status").filter({ hasText: "Saving the link" });
  await expect(pending).toContainText("next.json");
  await page.evaluate(() => {
    window.showOpenFilePicker = async () => {
      const dir = await navigator.storage.getDirectory();
      return [await dir.getFileHandle("first.json")];
    };
  });
  await page.getByRole("button", { name: "Select another JSON" }).click();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
  await expect(pending).toHaveCount(0);
  await page.evaluate(async () => {
    window.__rejectLink();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Reloaded the linked JSON")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reload latest" })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("project-name")).toHaveText("First link");
});

async function startSlowImport(page, current) {
  await page.addInitScript(data => {
    const { versions, ...project } = data;
    localStorage.setItem("pm_project", JSON.stringify(project));
    localStorage.setItem("pm_versions", JSON.stringify(versions));
    localStorage.setItem("pm_ui_locale", JSON.stringify("en"));
    const read = File.prototype.text;
    File.prototype.text = async function () {
      const text = await read.call(this);
      if (this.name === "slow.json") await new Promise(resolve => { window.__releaseImport = resolve; });
      return text;
    };
  }, current);
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
    name: "slow.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture("Imported plan"))),
  });
  await page.waitForFunction(() => typeof window.__releaseImport === "function");
}

test("an import confirmation above task details returns to the editor on Escape", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await startSlowImport(page, fixture("Current plan"));
  await dependency(page).focus();
  await page.getByRole("button", { name: "Details", exact: true }).press("Enter");
  const details = page.getByRole("dialog", { name: "Design", exact: true });
  const input = details.locator("input").first();
  await input.focus();
  await page.evaluate(() => window.__releaseImport());
  const confirmation = page.getByRole("dialog", { name: /^Replace the current tasks/ });
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await input.focus();
  await expect(confirmation.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(confirmation).toBeHidden();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(page.getByTestId("project-name")).toHaveText("Current plan");
  expect(errors).toEqual([]);
});

test("a slow JSON read preserves version additions, renames and deletions made before confirmation", async ({ page }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const current = fixture("Current plan");
  current.versions = [
    { id: "keep", name: "Keep version", createdAt: 2, tasks: [] },
    { id: "remove", name: "Remove version", createdAt: 1, tasks: [] },
  ];
  await startSlowImport(page, current);
  await page.getByRole("button", { name: /^Versions/ }).click();
  await page.locator('input[value="Keep version"]').fill("Renamed while reading");
  await page.getByRole("row").filter({ has: page.locator('input[value="Remove version"]') }).getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("textbox", { name: "Version name", exact: true }).fill("Added while reading");
  await page.getByRole("button", { name: "Save current schedule", exact: true }).click();
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  // The completed file read can replace a different pending confirmation.
  // Focus must not carry over from Restore to Import.
  await page.getByRole("button", { name: /^Restore this version/ }).press("Enter");
  const dialog = page.getByRole("dialog");
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Restore", exact: true })).toBeFocused();
  await page.evaluate(() => window.__releaseImport());
  const confirmImport = dialog.getByRole("button", { name: "Import", exact: true });
  await expect(confirmImport).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
  await confirmImport.click();
  await expect(page.getByTestId("project-name")).toHaveText("Imported plan");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const names = await page.evaluate(() => JSON.parse(localStorage.getItem("pm_versions")).map(version => version.name));
  expect(names).toEqual(["Added while reading", "Renamed while reading"]);
  expect(errors).toEqual([]);
});
