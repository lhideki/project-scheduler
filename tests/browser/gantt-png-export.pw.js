import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { PNG } from "pngjs";

// Synthetic fixtures only. The SVG capture observes the production rasterizer;
// the clipboard mock records its real PNG rather than substituting an image.
const NOW = "2026-10-12T12:00:00.000Z";
const HEADER_H = 64;
const ROW_H = 30;
const COMPARE_STRIDE = 52;
const leaf = (id, name, order, extra = {}) => ({
  id, name, parentId: null, order, startDate: "2026-10-12", duration: 2,
  assigneeId: "r", progress: 0, sprintIds: [], predecessors: [], ...extra,
});
const project = tasks => ({
  schemaVersion: 1, exportedAt: NOW, projectName: "PNG task list",
  tasks, resources: [{ id: "r", name: "Synthetic engineer", weeklyCapacity: 5, monthlyCapacity: 20 }],
  sprints: [], calendarExceptions: [], levelingOn: false, versions: [],
});
function hierarchyFixture() {
  const tasks = [leaf("root", "Release", 0)];
  for (let depth = 1; depth <= 8; depth++) {
    tasks.push(leaf(`level-${depth}`, `Level ${depth}`, 0, { parentId: depth === 1 ? "root" : `level-${depth - 1}` }));
  }
  tasks.push(leaf("deep-leaf", "日本語の長いタスク名🌸".repeat(24), 0, { parentId: "level-8" }));
  tasks.push(leaf("escaped", 'QA & <ready> "done"', 1, { parentId: "root" }));
  tasks.push(leaf("delivery", "Delivery", 1));
  tasks.push(leaf("milestone", "Ship", 2, { duration: 0, milestone: true, milestoneMode: "flexible" }));
  tasks.push(leaf("japanese-a", "顧客管理画面の新規登録と変更処理の入力項目を最終確認甲", 3));
  tasks.push(leaf("japanese-b", "顧客管理画面の新規登録と変更処理の入力項目を最終確認乙", 4));
  return project(tasks);
}
function recurringFixture() {
  return project([
    leaf("group", "Operations", 0),
    leaf("series", "Daily review", 0, { parentId: "group", duration: 1, recurrence: { frequency: "daily", interval: 1, endDate: "2026-10-14" } }),
    leaf("delivery", "Delivery", 1, { parentId: "group" }),
    leaf("milestone", "Launch", 1, { duration: 0, milestone: true, milestoneMode: "flexible" }),
  ]);
}

const labels = {
  en: { export: "Export", png: "Copy as PNG (visible area)", header: "Task name" },
  ja: { export: "書き出し", png: "PNGとしてコピー（表示範囲）", header: "タスク名" },
};
const errors = new WeakMap();
const downloads = new WeakMap();
test.beforeEach(async ({ page }) => {
  errors.set(page, []);
  downloads.set(page, []);
  page.on("pageerror", error => errors.get(page).push(error.message));
  page.on("download", download => downloads.get(page).push(download.suggestedFilename()));
  await page.clock.setFixedTime(new Date(NOW));
});
test.afterEach(async ({ page }) => {
  expect(errors.get(page), "No uncaught browser errors").toEqual([]);
});

async function boot(page, data, locale = "en", mode = "success") {
  await page.addInitScript(({ data, locale, mode }) => {
    const { versions, ...plan } = data;
    localStorage.setItem("pm_project", JSON.stringify(plan));
    localStorage.setItem("pm_versions", JSON.stringify(versions));
    localStorage.setItem("pm_ui_locale", JSON.stringify(locale));
    window.__pngMode = mode;
    window.__pngSvgs = [];
    window.__pngClipboard = [];
    const createObjectURL = URL.createObjectURL.bind(URL);
    URL.createObjectURL = blob => {
      if (blob.type.startsWith("image/svg+xml")) window.__pngSvgs.push(blob.text());
      return createObjectURL(blob);
    };
    Object.defineProperty(window, "ClipboardItem", { configurable: true, value: class {
      constructor(items) { this.items = items; this.types = Object.keys(items); }
      async getType(type) { return this.items[type]; }
    } });
    const clipboard = {
      async write(items) {
        for (const item of items) {
          const blob = await item.getType("image/png");
          const dataUrl = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
          });
          window.__pngClipboard.push({ types: item.types, type: blob.type, dataUrl });
        }
        if (window.__pngMode === "rejected") throw new DOMException("Clipboard permission denied", "NotAllowedError");
      },
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, get: () => window.__pngMode === "unavailable" ? undefined : clipboard });
  }, { data, locale, mode });
  await page.goto("/project_scheduler.html");
  await expect(page.getByTestId("save-status")).toHaveText(/^(Saved in this browser|このブラウザに保存済み)$/);
  await expect(page.locator("[data-wbs-column='name']")).toHaveCount(data.tasks.length);
}
const pane = page => page.locator("div.overflow-auto.flex-1.bg-white");
const stored = page => page.evaluate(() => ({
  project: JSON.parse(localStorage.getItem("pm_project")),
  versions: JSON.parse(localStorage.getItem("pm_versions")),
}));
async function layout(page) {
  return pane(page).evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return {
      width: el.clientWidth, height: el.clientHeight,
      scrollLeft: el.scrollLeft, scrollTop: el.scrollTop,
      x: bounds.x, y: bounds.y, outerWidth: bounds.width, outerHeight: bounds.height,
      dpr: window.devicePixelRatio,
      ids: [...document.querySelectorAll("[data-wbs-row-id]")].map(row => row.dataset.wbsRowId),
    };
  });
}
async function choosePng(page, locale = "en") {
  await page.getByRole("button", { name: labels[locale].export, exact: true }).click();
  await page.getByRole("menuitem", { name: labels[locale].png, exact: true }).click();
}
async function copyPng(page, locale = "en") {
  const count = await page.evaluate(() => window.__pngClipboard.length);
  await choosePng(page, locale);
  await expect.poll(() => page.evaluate(() => window.__pngClipboard.length)).toBe(count + 1);
  const captured = await page.evaluate(async () => ({
    ...window.__pngClipboard.at(-1), svg: await window.__pngSvgs.at(-1),
  }));
  expect(captured.types).toEqual(["image/png"]);
  expect(captured.type).toBe("image/png");
  return { svg: captured.svg, bytes: Buffer.from(captured.dataUrl.split(",")[1], "base64") };
}
async function downloadPng(page, mode) {
  await page.evaluate(mode => { window.__pngMode = mode; }, mode);
  const event = page.waitForEvent("download");
  await choosePng(page);
  const file = await event;
  expect(await file.failure()).toBeNull();
  expect(file.suggestedFilename()).toBe("PNG task list-gantt_2026-10-12.png");
  return {
    svg: await page.evaluate(async () => window.__pngSvgs.at(-1)),
    bytes: await readFile(await file.path()),
  };
}

// Inspect the emitted artifact, not a replacement implementation. Attaching a
// copy offscreen lets Chromium measure the same native SVG text and transforms.
async function inspectSvg(page, markup) {
  return page.evaluate(markup => {
    const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
    if (parsed.querySelector("parsererror")) throw new Error(parsed.documentElement.textContent);
    const svg = document.importNode(parsed.documentElement, true);
    svg.style.position = "fixed"; svg.style.left = "-10000px"; svg.style.top = "0";
    document.body.appendChild(svg);
    try {
      const taskList = svg.querySelector("[data-png-task-list]");
      const chart = svg.querySelector("[data-png-chart]");
      if (!taskList || !chart) throw new Error("PNG must contain distinct task-list and chart viewports");
      const rect = el => ({
        x: Number(el.getAttribute("x") || 0), y: Number(el.getAttribute("y") || 0),
        width: Number(el.getAttribute("width")), height: Number(el.getAttribute("height")),
        overflow: getComputedStyle(el).overflow,
      });
      const point = (el, x, y) => {
        const p = new DOMPoint(x, y).matrixTransform(el.getScreenCTM()).matrixTransform(svg.getScreenCTM().inverse());
        return { x: p.x, y: p.y };
      };
      const shape = el => {
        const bounds = rect(el);
        return { ...bounds, center: point(el, bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) };
      };
      const rows = [...taskList.querySelectorAll("[data-png-task-id]")].map(row => {
        const name = row.querySelector("[data-png-task-name]");
        if (!name) throw new Error("Every compact task row needs one name");
        const spans = [...name.querySelectorAll("tspan")];
        const lines = (spans.length ? spans : [name]).map(line => {
          const x = line.x.baseVal.getItem(0).value;
          const y = line.y.baseVal.getItem(0).value;
          return { text: line.textContent, x, y, center: point(line, x, y), width: line.getComputedTextLength() };
        });
        const baseline = row.querySelector(":scope > text:not([data-png-task-name])");
        return {
          id: row.getAttribute("data-png-task-id"), depth: Number(row.getAttribute("data-depth")),
          name: name.textContent, rowText: row.textContent, lines,
          center: { x: lines[0].center.x, y: (lines[0].center.y + lines.at(-1).center.y) / 2 },
          textWidth: Math.max(...lines.map(line => line.width)),
          fontWeight: getComputedStyle(name).fontWeight,
          nameCount: row.querySelectorAll("[data-png-task-name]").length,
          baselineCenter: baseline ? point(baseline, baseline.x.baseVal.getItem(0).value, baseline.y.baseVal.getItem(0).value) : null,
        };
      });
      const chartSvgs = [...chart.querySelectorAll("svg")].map(rect);
      return {
        width: Number(svg.getAttribute("width")), height: Number(svg.getAttribute("height")),
        list: rect(taskList), listBody: rect(taskList.querySelector("svg")), chart: rect(chart), rows, chartSvgs,
        header: svg.querySelector("[data-png-task-header]")?.textContent,
        forbiddenElements: svg.querySelectorAll("foreignObject, input, button, select, textarea, script").length,
        editingCells: svg.querySelectorAll("[data-wbs-cell], [data-wbs-row-id]").length,
        listText: taskList.textContent,
        series: [...chart.querySelectorAll("[data-series-id][data-occurrence-date]")].map(el => ({
          id: el.getAttribute("data-series-id"), date: el.getAttribute("data-occurrence-date"),
          ...shape(el.querySelector("rect")),
        })),
        baselineOccurrences: chart.querySelectorAll("[data-baseline-occurrence]").length,
        baselineBars: [...chart.querySelectorAll('rect[fill="#94A3B8"]')].map(shape),
        milestoneCount: chart.querySelectorAll('rect[transform^="rotate(45"][width="12"]').length,
        milestones: [...chart.querySelectorAll('rect[transform^="rotate(45"][width="12"]')].map(shape),
        ordinaryBars: [...chart.querySelectorAll("[data-task-bar]")].map(el => ({
          id: el.getAttribute("data-task-bar"), ...shape(el.querySelector(":scope > rect")),
        })),
      };
    } finally { svg.remove(); }
  }, markup);
}
function assertArtifact(artifact, before, stride = ROW_H) {
  const png = PNG.sync.read(artifact.bytes);
  expect(png.width).toBe(Math.round(artifact.metrics.width * before.dpr));
  expect(png.height).toBe(Math.round(artifact.metrics.height * before.dpr));
  const m = artifact.metrics;
  expect(m.list.width).toBeGreaterThanOrEqual(180);
  expect(m.list.width).toBeLessThanOrEqual(280);
  expect(m.width).toBe(m.list.width + before.width);
  expect(m.chart.x).toBe(m.list.width);
  expect(m.chart.width, "The visible chart must not be narrowed to fit the task list").toBe(before.width);
  expect(m.height).toBe(Math.min(before.height, HEADER_H + before.ids.length * stride - before.scrollTop));
  expect(m.forbiddenElements).toBe(0);
  expect(m.editingCells).toBe(0);
  const bodyHeight = m.height - HEADER_H;
  const expectedIds = before.ids.filter((_, index) => index * stride + stride > before.scrollTop && index * stride < before.scrollTop + bodyHeight);
  expect(m.rows.map(row => row.id)).toEqual(expectedIds);
  for (const row of m.rows) {
    const index = before.ids.indexOf(row.id);
    expect(row.nameCount).toBe(1);
    expect(row.lines.length).toBeGreaterThanOrEqual(1);
    expect(row.lines.length).toBeLessThanOrEqual(2);
    expect(row.center.y, `Current-row center for ${row.id}`).toBeCloseTo(HEADER_H + index * stride - before.scrollTop + ROW_H / 2, 5);
    expect(row.center.x).toBeGreaterThanOrEqual(0);
    expect(row.center.x + row.textWidth, `Name ${row.id} stays inside its column`).toBeLessThanOrEqual(m.list.width - 1);
    if (row.center.y > HEADER_H + 9 && row.center.y < m.height - 9) {
      let ink = 0;
      for (let y = Math.floor((row.center.y - 8) * before.dpr); y < Math.ceil((row.center.y + 8) * before.dpr); y++) {
        for (let x = Math.floor(row.center.x * before.dpr); x < Math.ceil((row.center.x + row.textWidth) * before.dpr); x++) {
          const offset = (y * png.width + x) * 4;
          if (png.data[offset] < 150 && png.data[offset + 1] < 150 && png.data[offset + 2] < 150) ink++;
        }
      }
      expect(ink, `The real PNG renders the name for ${row.id}`).toBeGreaterThan(0);
    }
  }
  return png;
}
function assertVisibleBarPixels(png, metrics, bars, dpr) {
  const visible = bars.filter(bar => bar.center.x > metrics.chart.x + 2 && bar.center.x < metrics.width - 2
    && bar.center.y > HEADER_H + 15 && bar.center.y < metrics.height - 15);
  expect(visible.length, "At least one real task bar must be inside the exported chart viewport").toBeGreaterThan(0);
  for (const bar of visible) {
    const pixel = y => {
      const offset = (Math.floor(y * dpr) * png.width + Math.floor(bar.center.x * dpr)) * 4;
      return [...png.data.subarray(offset, offset + 3)];
    };
    const rgb = pixel(bar.center.y);
    // Compare with the empty 30px current-lane margin in the same date column.
    // A translucent blue bar over a yellow holiday can be nearly neutral, so
    // saturation alone is not evidence that a bar is absent.
    const background = pixel(bar.center.y - 12);
    const difference = rgb.reduce((total, value, index) => total + Math.abs(value - background[index]), 0);
    expect(difference, "The decoded PNG contains a task bar distinct from its actual date-column background").toBeGreaterThan(25);
  }
}
async function capture(page, locale = "en") {
  const artifact = await copyPng(page, locale);
  artifact.metrics = await inspectSvg(page, artifact.svg);
  return artifact;
}
async function evidence(page, testInfo, stem, artifact) {
  await testInfo.attach(`${stem}-export.png`, { body: artifact.bytes, contentType: "image/png" });
  await testInfo.attach(`${stem}-export.svg`, { body: Buffer.from(artifact.svg), contentType: "image/svg+xml" });
  await testInfo.attach(`${stem}-geometry.json`, { body: Buffer.from(JSON.stringify(artifact.metrics, null, 2)), contentType: "application/json" });
  const path = testInfo.outputPath(`${stem}-ui.png`);
  await page.screenshot({ path, fullPage: true });
  await testInfo.attach(`${stem}-ui.png`, { path, contentType: "image/png" });
}

for (const locale of ["en", "ja"]) {
  test(`compact ${locale} task names preserve hierarchy, safe text and cropped native-SVG output`, async ({ page }, testInfo) => {
    const data = hierarchyFixture();
    await boot(page, data, locale);
    const before = await layout(page);
    const saved = await stored(page);
    const artifact = await capture(page, locale);
    assertArtifact(artifact, before);
    const { metrics: m } = artifact;
    expect(m.header).toBe(labels[locale].header);
    expect(m.height).toBe(HEADER_H + data.tasks.length * ROW_H);
    expect(m.rows.find(row => row.id === "escaped").name).toBe('QA & <ready> "done"');
    expect(artifact.svg).toContain("QA &amp; &lt;ready&gt;");
    expect(m.rows.find(row => row.id === "deep-leaf").name).toMatch(/(?:…|\.\.\.)$/);
    expect(m.rows.find(row => row.id === "deep-leaf").name).not.toContain("\ufffd");
    for (const id of ["japanese-a", "japanese-b"]) {
      const row = m.rows.find(row => row.id === id);
      expect(row.name, "Ordinary long Japanese names remain fully readable").toBe(data.tasks.find(task => task.id === id).name);
    }
    const chain = m.rows.filter(row => row.id === "root" || row.id.startsWith("level-") || row.id === "deep-leaf");
    expect(chain.map(row => row.depth)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (let index = 1; index <= 6; index++) expect(chain[index].center.x - chain[index - 1].center.x).toBe(12);
    // Depth keeps increasing even after visual indentation reaches its cap.
    expect(chain[8].center.x).toBe(chain[7].center.x);
    expect(chain[9].name).toMatch(/^↳10 /);
    expect(Number(chain[0].fontWeight)).toBeGreaterThanOrEqual(600);
    expect(m.milestoneCount).toBe(1);
    expect(await layout(page)).toEqual(before);
    expect(await stored(page)).toEqual(saved);
    expect(downloads.get(page)).toEqual([]);
    await evidence(page, testInfo, `62-compact-hierarchy-${locale}`, artifact);
  });
}

test("a decade of daily ticks stays bounded and aligned across jumps, resizes, zoom and PNG", async ({ page }, testInfo) => {
  await boot(page, project([
    leaf("first", "First review", 0, { startDate: "2027-01-05" }),
    leaf("last", "Final review", 1, { startDate: "2037-01-05" }),
    leaf("signoff", "Sign-off", 2, { startDate: "2037-01-06" }),
  ]));
  const saved = await stored(page);
  const initial = await pane(page).evaluate(el => el.scrollWidth);
  expect(initial).toBeGreaterThan(3650 * 20);
  const verify = async dayWidth => {
    await expect.poll(() => pane(page).evaluate((el, { now, dayWidth }) => {
      const ticks = el.querySelectorAll("[data-gantt-tick]");
      const left = el.scrollLeft, right = left + el.clientWidth;
      const visible = [...ticks].filter(t => t.offsetLeft < right && t.offsetLeft + t.offsetWidth > left);
      const first = Math.floor(left / dayWidth);
      const expected = Math.ceil(right / dayWidth) - first;
      return ticks.length < 500 && visible.length === expected && visible.every((tick, i) => {
        const date = new Date(Date.parse(now) + (first + i) * 86400000);
        return tick.dataset.ganttTick === date.toISOString().slice(0, 10)
          && tick.offsetLeft === (first + i) * dayWidth && tick.offsetWidth === dayWidth
          && tick.firstElementChild.textContent === String(date.getUTCDate());
      });
    }, { now: NOW, dayWidth })).toBe(true);
  };
  for (const fraction of [0, 0.36, 1, 0.1, 0.85]) {
    await pane(page).evaluate((el, fraction) => { el.scrollLeft = el.scrollWidth * fraction; }, fraction);
    await verify(20);
    expect(await pane(page).evaluate(el => el.scrollWidth)).toBe(initial);
  }
  await page.setViewportSize({ width: 1580, height: 820 });
  await verify(20);
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  await verify(26);
  const bar = page.locator('[data-task-bar="last"] > rect').first();
  await bar.scrollIntoViewIfNeeded();
  await expect(bar).toBeInViewport();
  await verify(26);
  const before = await layout(page);
  const artifact = await capture(page);
  const png = assertArtifact(artifact, before);
  assertVisibleBarPixels(png, artifact.metrics, artifact.metrics.ordinaryBars.filter(b => b.id === "last"), before.dpr);
  expect(await layout(page)).toEqual(before);
  expect(await stored(page)).toEqual(saved);
  await testInfo.attach("end-of-decade.png", { body: artifact.bytes, contentType: "image/png" });
  const zoomOut = page.getByRole("button", { name: /^Zoom out/ });
  for (const [steps, width, days] of [[3, 12, 7], [5, 3, 31]]) {
    for (let i = 0; i < steps; i++) await zoomOut.click();
    await pane(page).evaluate(el => { el.scrollLeft = el.scrollWidth / 2; });
    const middle = pane(page).locator("[data-gantt-tick]");
    await expect.poll(() => middle.evaluateAll((ticks, { width, days }) => {
      const pane = ticks[0]?.closest(".overflow-auto");
      if (!pane) return false;
      const x = pane.scrollLeft + pane.clientWidth / 2;
      const tick = ticks.find(t => t.offsetLeft <= x && t.offsetLeft + t.offsetWidth > x);
      return !!tick && tick.offsetWidth >= (days === 7 ? 7 : 28) * width && tick.offsetWidth <= days * width;
    }, { width, days })).toBe(true);
  }
  expect(await stored(page)).toEqual(saved);
});

test("opening a future plan includes the first scheduled bar in the visible PNG", async ({ page }) => {
  await boot(page, project([
    leaf("later", "Later", 0, { startDate: "2027-07-05" }),
    leaf("first", "First", 1, { startDate: "2027-04-01" }),
    leaf("review", "Review", 2, { startDate: "2027-04-06" }),
  ]));
  const first = page.locator('[data-task-bar="first"] > rect').first();
  await expect(first).toBeInViewport();
  const before = await layout(page);
  expect(before.scrollLeft).toBeGreaterThan(0);
  const saved = await stored(page);
  const artifact = await capture(page);
  const png = assertArtifact(artifact, before);
  const bars = artifact.metrics.ordinaryBars.filter(bar => bar.id === "first");
  assertVisibleBarPixels(png, artifact.metrics, bars, before.dpr);
  expect(await layout(page)).toEqual(before);
  expect(await stored(page)).toEqual(saved);
});

test("future plan imports position the timeline once and preserve later manual scrolling", async ({ page }) => {
  await boot(page, project([leaf("a", "Original", 0, { startDate: "2026-10-19" })]));
  expect((await layout(page)).scrollLeft).toBe(0);
  const load = async (name, startDate) => {
    await page.locator('input[type="file"][aria-label="Import"]').setInputFiles({
      name: "plan.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(project([leaf("a", name, 0, { startDate })]))),
    });
    await page.getByRole("dialog").getByRole("button", { name: "Import", exact: true }).click();
    await expect(page.locator('[data-wbs-cell="a:name"]')).toHaveValue(name);
    await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  };
  await load("Future", "2027-04-01");
  const bar = page.locator('[data-task-bar="a"] > rect').first();
  await expect(bar).toBeInViewport();
  await pane(page).evaluate(el => { el.scrollLeft = 17; });
  await page.locator('[data-wbs-cell="a:name"]').fill("Edited");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  expect((await layout(page)).scrollLeft).toBe(17);
  await expect(bar).not.toBeInViewport();
  await page.getByRole("button", { name: "Zoom in", exact: true }).click();
  expect((await layout(page)).scrollLeft).toBe(17);
  await load("Near", "2026-10-19");
  await expect(bar).toBeInViewport();
  expect((await layout(page)).scrollLeft).toBe(0);
  const statusDate = page.getByLabel("Status date (for the progress line and the today line)", { exact: true });
  await statusDate.fill("2026-10-01");
  await load("Keep manual status date", "2027-05-06");
  await expect(statusDate).toHaveValue("2026-10-01");
  expect((await layout(page)).scrollLeft).toBe(0);
});

test("vertical and horizontal scrolling export the visible flat rows with independent clipping", async ({ page }, testInfo) => {
  const tasks = Array.from({ length: 65 }, (_, index) => leaf(`task-${index}`, index === 0 ? "Offscreen long name ".repeat(30) : `Task ${index}`, index, {
    startDate: index >= 11 ? "2026-11-02" : "2026-10-12",
  }));
  tasks.at(-1).startDate = "2027-03-01"; // Make horizontal scrolling meaningful.
  await boot(page, project(tasks));
  await pane(page).evaluate(el => { el.scrollTop = 11 * 30 + 11; el.scrollLeft = 217; });
  await expect.poll(async () => (await layout(page)).scrollTop).toBe(341);
  await expect.poll(async () => (await layout(page)).scrollLeft).toBe(217);
  const before = await layout(page);
  const saved = await stored(page);
  const artifact = await capture(page);
  await evidence(page, testInfo, "62-scrolled-visible-bars", artifact);
  const png = assertArtifact(artifact, before);
  const { metrics: m } = artifact;
  expect(m.rows[0].id).toBe("task-11");
  expect(m.rows[0].center.y).toBe(HEADER_H + 4);
  expect(m.rows.at(-1).center.y).toBeGreaterThan(m.height - ROW_H);
  expect(m.list.width, "Offscreen long names must not widen this export").toBe(180);
  expect(m.list.y).toBe(0);
  expect(m.listBody.y).toBe(HEADER_H);
  expect(m.listBody.height).toBe(m.height - HEADER_H);
  expect(m.listBody.overflow).toBe("hidden");
  expect(m.list.overflow).toBe("hidden");
  expect(m.chart.overflow).toBe("hidden");
  expect(m.chartSvgs.filter(svg => svg.x === -before.scrollLeft)).toHaveLength(3);
  expect(m.chartSvgs.filter(svg => svg.y === HEADER_H - before.scrollTop)).toHaveLength(2);
  expect(m.chartSvgs.filter(svg => svg.y === 0 && svg.height === HEADER_H)).toHaveLength(1);
  const visibleRowBars = m.rows.map(row => {
    const bar = m.ordinaryBars.find(bar => bar.id === row.id);
    expect(bar, `An ordinary bar exists for visible task ${row.id}`).toBeTruthy();
    expect(bar.center.y, `Task ${row.id} is centered on its real exported bar`).toBeCloseTo(row.center.y, 5);
    return bar;
  });
  assertVisibleBarPixels(png, m, visibleRowBars, before.dpr);
  // The left margin stays white even where the horizontally scrolled chart has
  // weekend shading, bars, dependency lines and its current-day marker.
  for (let y = HEADER_H + 2; y < m.height - 2; y++) {
    if ((y - HEADER_H + before.scrollTop) % ROW_H <= 1 || (y - HEADER_H + before.scrollTop) % ROW_H >= ROW_H - 1) continue;
    const offset = (y * png.width + 4) * 4;
    expect(Array.from(png.data.subarray(offset, offset + 4))).toEqual([255, 255, 255, 255]);
  }
  expect(await layout(page)).toEqual(before);
  expect(await stored(page)).toEqual(saved);

  await pane(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect.poll(async () => (await layout(page)).scrollTop).toBeGreaterThan(before.scrollTop);
  const bottom = await layout(page);
  const bottomArtifact = await capture(page);
  assertArtifact(bottomArtifact, bottom);
  expect(bottomArtifact.metrics.rows.at(-1).id).toBe("task-64");
  expect(bottomArtifact.metrics.height, "The new-task row is cropped at the end of a scrolled plan").toBeLessThan(bottom.height);
  expect(await stored(page)).toEqual(saved);
  await evidence(page, testInfo, "62-scrolled-bottom-crop", bottomArtifact);
});

test("collapsing a group removes descendants and recomputes the compact width without changing tasks", async ({ page }, testInfo) => {
  const data = hierarchyFixture();
  data.tasks = data.tasks.filter(task => !task.id.startsWith("japanese-"));
  await boot(page, data);
  const saved = await stored(page);
  const expanded = await capture(page);
  expect(expanded.metrics.list.width).toBe(280);
  await page.locator('[data-wbs-cell="root:name"]').locator("..").getByRole("button").click();
  await expect(page.locator('[data-wbs-row-id="deep-leaf"]')).toHaveCount(0);
  const before = await layout(page);
  const artifact = await capture(page);
  assertArtifact(artifact, before);
  expect(artifact.metrics.rows.map(row => row.id)).toEqual(["root", "delivery", "milestone"]);
  expect(artifact.metrics.list.width).toBe(180);
  expect(artifact.metrics.listText).not.toContain("Level");
  expect(artifact.metrics.listText).not.toContain("日本語");
  expect(artifact.metrics.height).toBe(HEADER_H + 3 * ROW_H);
  expect(await stored(page)).toEqual(saved);
  await evidence(page, testInfo, "62-collapsed-hierarchy", artifact);
});

test("adding X above A and B keeps baseline dates, finish deltas and exported bars with A and B", async ({ page }, testInfo) => {
  await boot(page, project([
    leaf("a", "A", 0, { startDate: "2026-10-13", duration: 1 }),
    leaf("b", "B", 1, { startDate: "2026-10-16", duration: 1 }),
  ]));
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  await page.getByRole("button", { name: "Task", exact: true }).click();
  const added = page.locator("[data-wbs-column=name]").last();
  await added.fill("X");
  await added.blur();
  const grips = page.getByTitle("Drag to reorder");
  const first = await grips.first().boundingBox();
  const last = await grips.last().boundingBox();
  await page.mouse.move(last.x + 5, last.y + 5);
  await page.mouse.down();
  await page.mouse.move(first.x + 5, first.y - 3, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator("[data-wbs-column=name]").first()).toHaveValue("X");
  await expect(page.locator('[data-wbs-row-id="a"]')).toHaveText("2");
  await page.locator('[data-wbs-cell="a:startDate"]').fill("2026-10-14");
  await expect(page.getByTestId("save-status")).toHaveText("Saved in this browser");
  const persisted = await stored(page);
  const comparison = page.getByRole("combobox", { name: /same project by task ID/ });
  await comparison.selectOption({ index: 1 });
  await expect(page.locator("[data-baseline-row]").first()).toHaveText("No match in baseline");
  await expect(page.locator('[data-baseline-row="a"]')).toContainText("10/13/2026");
  await expect(page.locator('[data-baseline-row="a"]').getByTitle("1 day later than the baseline")).toHaveText("+1");
  await expect(page.locator('[data-baseline-row="b"]')).toContainText("10/16/2026");
  await expect(page.locator('[data-baseline-row="b"]')).toContainText("±0");
  await expect(page.locator("[data-baseline-task]")).toHaveCount(2);
  const before = await layout(page);
  const artifact = await capture(page);
  const png = assertArtifact(artifact, before, COMPARE_STRIDE);
  const { rows, ordinaryBars, baselineBars } = artifact.metrics;
  expect(rows.map(row => row.name)).toEqual(["X", "A", "B"]);
  expect(rows[0].rowText).toContain("No match in baseline");
  expect(rows.slice(1).every(row => row.rowText.includes("Version 1"))).toBe(true);
  expect(baselineBars).toHaveLength(2);
  for (const [i, id] of ["a", "b"].entries()) {
    const bar = baselineBars[i];
    expect(bar.center.y).toBe(rows[i + 1].baselineCenter.y);
    const current = ordinaryBars.find(item => item.id === id);
    expect(current.x - bar.x).toBe(i === 0 ? current.width : 0);
    const offset = (Math.floor(bar.center.y * before.dpr) * png.width + Math.floor(bar.center.x * before.dpr)) * 4;
    expect(png.data[offset], "the actual PNG has a gray baseline at the matched position").toBeLessThan(200);
  }
  await evidence(page, testInfo, "68-renumbered-baseline", artifact);
  await page.getByRole("combobox", { name: "Display language" }).selectOption("ja");
  await expect(page.locator("[data-baseline-row]").first()).toHaveText("比較対象なし");
  await page.getByRole("combobox", { name: /タスクIDで照合/ }).selectOption("");
  await expect(page.locator("[data-baseline-row]")).toHaveCount(0);
  expect(await stored(page)).toEqual(persisted);
});

test("recurring comparisons use the original date within each series and omit unpaired bars from PNG", async ({ page }, testInfo) => {
  const recurrence = { frequency: "daily", interval: 1, endDate: "2026-10-14" };
  const data = project([
    leaf("right", "Review", 0, { duration: 1, recurrence }),
    leaf("left", "Review", 1, { duration: 1, recurrence, occurrenceOverrides: {
      "2026-10-12": { startDate: "2026-10-16" }, "2026-10-14": { skipped: true },
    } }),
  ]);
  const occurrence = (day, start = day) => ({
    occurrenceDate: `2026-10-${day}`, schedStart: `2026-10-${start}`, schedFinish: `2026-10-${start}`,
  });
  const saved = (id, wbsNo, occurrences) => ({
    id, name: "Review", wbsNo, level: 0, hasChildren: false, critical: false, milestone: false,
    assigneeId: "r", progress: 0, schedStart: "2026-10-12", schedFinish: "2026-10-16", occurrences,
  });
  data.versions = [{ id: "v", name: "Previous", hasWbsInfo: true, createdAt: 1, tasks: [
    saved("left", "1", [occurrence(15, 16), { ...occurrence(14), skipped: true }, occurrence(12, 13)]),
    saved("right", "2", [occurrence(12), occurrence(13), occurrence(14, 16)]),
  ] }];
  await boot(page, data);
  const persisted = await stored(page);
  await page.getByRole("combobox", { name: /same project by task ID/ }).selectOption("v");
  const left = page.locator('[data-baseline-task="left"]');
  await expect(left.locator("[data-baseline-occurrence]")).toHaveCount(2);
  await expect(left.locator('[data-baseline-occurrence="2026-10-14"] title')).toContainText("Skipped");
  await expect(page.locator('[data-baseline-task="right"] [data-baseline-occurrence]')).toHaveCount(3);
  await expect(page.locator('[data-baseline-row="left"]')).toHaveText("2 matching occurrences · Previous");
  await expect(page.locator('[data-baseline-row="right"]')).toContainText("-2");
  await page.locator('[data-series-id="left"][data-occurrence-date="2026-10-12"]').hover();
  await expect(page.getByText(/3 days later than the baseline/)).toBeVisible();
  await page.locator('[data-series-id="left"][data-occurrence-date="2026-10-13"]').hover();
  await expect(page.getByText("No match in baseline", { exact: true })).toBeVisible();
  const before = await layout(page);
  const artifact = await capture(page);
  assertArtifact(artifact, before, COMPARE_STRIDE);
  expect(artifact.metrics.baselineOccurrences).toBe(5);
  expect(artifact.metrics.rows[1].rowText).toContain("2 matching occurrences");
  expect(artifact.svg).not.toContain('data-baseline-occurrence="2026-10-15"');
  expect(await stored(page)).toEqual(persisted);
  await evidence(page, testInfo, "68-recurring-baseline", artifact);
});

test("recurrence is one name row and comparison keeps the current and baseline lanes aligned", async ({ page }, testInfo) => {
  await boot(page, recurringFixture());
  await expect(page.locator('[data-series-id="series"][data-occurrence-date]')).toHaveCount(3);
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  const comparison = page.getByRole("combobox", { name: /same project by task ID/ });
  await expect(comparison.locator("option")).toHaveCount(2);
  await comparison.selectOption({ index: 1 });
  await expect(page.locator("[data-baseline-occurrence]")).toHaveCount(3);
  await expect.poll(async () => (await stored(page)).versions.length).toBe(1);
  const saved = await stored(page);
  const before = await layout(page);
  const artifact = await capture(page);
  assertArtifact(artifact, before, COMPARE_STRIDE);
  const { metrics: m } = artifact;
  expect(m.rows.map(row => row.id)).toEqual(["group", "series", "delivery", "milestone"]);
  expect(m.rows.filter(row => row.name === "Daily review")).toHaveLength(1);
  expect(m.series.map(bar => bar.date)).toEqual(["2026-10-12", "2026-10-13", "2026-10-14"]);
  expect(m.series.map(bar => bar.y)).toEqual([COMPARE_STRIDE + 6, COMPARE_STRIDE + 6, COMPARE_STRIDE + 6]);
  expect(m.baselineOccurrences).toBe(3);
  expect(m.milestoneCount).toBe(1);
  expect(m.ordinaryBars.find(bar => bar.id === "delivery").y).toBe(2 * COMPARE_STRIDE + 6);
  expect(m.height).toBe(HEADER_H + 4 * COMPARE_STRIDE);
  expect(await layout(page)).toEqual(before);
  expect(await stored(page)).toEqual(saved);
  await evidence(page, testInfo, "62-recurring-milestone-comparison", artifact);
});

test("scrolled comparison clips a baseline-only first row while recurring and milestone rows stay aligned", async ({ page }, testInfo) => {
  const data = recurringFixture();
  data.tasks[0].order = 7;
  data.tasks[1].startDate = "2026-11-02";
  data.tasks[1].recurrence.endDate = "2026-11-04";
  data.tasks[2].startDate = "2026-11-02";
  data.tasks[3].startDate = "2026-11-02";
  data.tasks[3].order = 8;
  data.tasks.unshift(...Array.from({ length: 7 }, (_, index) => leaf(`before-${index}`, `Earlier task ${index}`, index, {
    startDate: index === 0 ? "2026-10-12" : "2026-11-02",
  })));
  data.tasks.push(...Array.from({ length: 25 }, (_, index) => leaf(`after-${index}`, `Later task ${index}`, 9 + index, {
    startDate: index === 24 ? "2027-03-01" : "2026-11-02",
  })));
  await boot(page, data);
  await page.getByRole("button", { name: "Save version", exact: true }).click();
  const comparison = page.getByRole("combobox", { name: /same project by task ID/ });
  await expect(comparison.locator("option")).toHaveCount(2);
  await comparison.selectOption({ index: 1 });
  await expect(page.locator("[data-baseline-occurrence]")).toHaveCount(3);
  await expect.poll(async () => (await stored(page)).versions.length).toBe(1);
  // Current lane ends at offset 30; offset 37 leaves only 15px of its baseline
  // visible underneath the sticky header, followed by complete 52px row pairs.
  await pane(page).evaluate(el => { el.scrollTop = 6 * 52 + 37; el.scrollLeft = 217; });
  await expect.poll(async () => (await layout(page)).scrollTop).toBe(349);
  await expect.poll(async () => (await layout(page)).scrollLeft).toBe(217);
  const before = await layout(page);
  const saved = await stored(page);
  const artifact = await capture(page);
  await evidence(page, testInfo, "62-scrolled-comparison-visible-bars", artifact);
  const png = assertArtifact(artifact, before, COMPARE_STRIDE);
  const { metrics: m } = artifact;
  expect(m.rows[0].id).toBe("before-6");
  expect(m.rows[0].center.y + ROW_H / 2, "The first current task lane is completely above the body clip").toBeLessThan(HEADER_H);
  expect(m.rows[0].baselineCenter.y).toBe(HEADER_H + 4);
  const firstBaseline = m.baselineBars.find(bar => Math.abs(bar.center.y - m.rows[0].baselineCenter.y) < 0.01);
  expect(firstBaseline, "The first visible baseline label aligns with its baseline bar").toBeTruthy();
  expect(firstBaseline.center.x).toBeGreaterThan(m.chart.x);
  expect(firstBaseline.center.x).toBeLessThan(m.width);
  for (const row of m.rows) {
    expect(row.baselineCenter.y - row.center.y).toBe(COMPARE_STRIDE / 2);
    const bar = m.ordinaryBars.find(bar => bar.id === row.id);
    if (bar) expect(bar.center.y).toBeCloseTo(row.center.y, 5);
  }
  const recurring = m.rows.find(row => row.id === "series");
  expect(m.rows.filter(row => row.id === "series")).toHaveLength(1);
  expect(m.series.map(bar => bar.date)).toEqual(["2026-11-02", "2026-11-03", "2026-11-04"]);
  for (const bar of m.series) expect(bar.center.y).toBeCloseTo(recurring.center.y, 5);
  expect(m.baselineOccurrences).toBe(3);
  expect(m.milestones).toHaveLength(1);
  expect(m.milestones[0].center.y).toBeCloseTo(m.rows.find(row => row.id === "milestone").center.y, 5);
  expect(m.listBody.y).toBe(HEADER_H);
  expect(m.listBody.overflow).toBe("hidden");
  expect(m.chartSvgs.filter(svg => svg.x === -before.scrollLeft)).toHaveLength(3);
  expect(m.chartSvgs.filter(svg => svg.y === HEADER_H - before.scrollTop)).toHaveLength(2);
  assertVisibleBarPixels(png, m, [...m.series, ...m.milestones, ...m.ordinaryBars], before.dpr);
  expect(await layout(page)).toEqual(before);
  expect(await stored(page)).toEqual(saved);
});

for (const locale of ["en", "ja"]) {
  test(`${locale} hidden chart cannot replace the clipboard or download a task-list-only PNG`, async ({ page }) => {
    // The pixel check samples a full inner row, clear of both clipping edges.
    await boot(page, project([leaf("a", "Plan", 0), leaf("b", "Design", 1), leaf("c", "Review", 2)]),
      locale, locale === "en" ? "success" : "unavailable");
    const saved = await stored(page);
    const original = page.viewportSize();
    const chart = await layout(page);
    await page.setViewportSize({ ...original, width: Math.floor(chart.x) });
    const hidden = await layout(page);
    expect(hidden.width).toBe(0);
    await choosePng(page, locale);
    await expect(page.getByRole("alert").filter({ hasText: locale === "ja" ? /仕切りを左/ : /divider to the left/ })).toBeInViewport();
    expect(await page.evaluate(() => [window.__pngClipboard.length, window.__pngSvgs.length])).toEqual([0, 0]);
    expect(downloads.get(page)).toEqual([]);
    expect(await layout(page)).toEqual(hidden);
    expect(await stored(page)).toEqual(saved);

    // Reopening the chart should suffice. No reload, project change or manual retry of a save.
    await page.setViewportSize(original);
    await page.evaluate(() => { window.__pngMode = "success"; });
    const visible = await layout(page);
    const artifact = await capture(page, locale);
    const png = assertArtifact(artifact, visible);
    assertVisibleBarPixels(png, artifact.metrics, artifact.metrics.ordinaryBars, visible.dpr);
    expect(await stored(page)).toEqual(saved);
  });
}

test("an export showing only the date header is refused until the task area is visible", async ({ page }) => {
  await boot(page, project([leaf("a", "Design", 0)]));
  const saved = await stored(page);
  const original = page.viewportSize();
  const chart = await layout(page);
  await page.setViewportSize({ ...original, height: original.height - chart.height + HEADER_H });
  expect((await layout(page)).height).toBe(HEADER_H);
  await choosePng(page);
  await expect(page.getByRole("alert").filter({ hasText: "taller" })).toBeInViewport();
  expect(await page.evaluate(() => [window.__pngClipboard.length, window.__pngSvgs.length])).toEqual([0, 0]);
  expect(downloads.get(page)).toEqual([]);
  await page.setViewportSize(original);
  const restored = await capture(page);
  assertArtifact(restored, await layout(page));
  expect(await stored(page)).toEqual(saved);
});

test("scrolling past the last task cannot export an empty header", async ({ page }) => {
  await boot(page, project([leaf("a", "Design", 0)]));
  const chart = await layout(page);
  const original = page.viewportSize();
  await page.setViewportSize({ ...original, height: original.height - chart.height + HEADER_H + 10 });
  await pane(page).evaluate(el => { el.scrollTop = el.scrollHeight; });
  expect((await layout(page)).scrollTop).toBeGreaterThanOrEqual(ROW_H);
  await choosePng(page);
  const alert = page.getByRole("alert").filter({ hasText: "Scroll" });
  await expect(alert).toBeVisible();
  const first = await alert.elementHandle();
  await choosePng(page);
  await expect.poll(() => first.evaluate(el => el.isConnected)).toBe(false);
  await expect(alert).toBeVisible();
  expect(await page.evaluate(() => [window.__pngClipboard.length, window.__pngSvgs.length])).toEqual([0, 0]);
  expect(downloads.get(page)).toEqual([]);
  await pane(page).evaluate(el => { el.scrollTop = 0; });
  assertArtifact(await capture(page), await layout(page));
});

test.describe("high-DPI copy and download", () => {
  test.use({ deviceScaleFactor: 2 });
  test("clipboard rejection and unsupported clipboard download pixel-identical real PNGs", async ({ page }, testInfo) => {
    await boot(page, recurringFixture());
    const before = await layout(page);
    const saved = await stored(page);
    const copied = await capture(page);
    const decoded = assertArtifact(copied, before);
    expect(before.dpr).toBe(2);
    expect(downloads.get(page)).toEqual([]);
    for (const mode of ["rejected", "unavailable"]) {
      const fallback = await downloadPng(page, mode);
      const png = PNG.sync.read(fallback.bytes);
      expect(png.width).toBe(decoded.width);
      expect(png.height).toBe(decoded.height);
      expect(png.data.equals(decoded.data), `${mode} download pixels equal the clipboard image`).toBe(true);
      expect(fallback.bytes.equals(copied.bytes), `${mode} keeps the same encoded PNG`).toBe(true);
      await testInfo.attach(`62-${mode}-fallback.png`, { body: fallback.bytes, contentType: "image/png" });
    }
    expect(await page.evaluate(() => window.__pngClipboard.length)).toBe(2);
    expect(await layout(page)).toEqual(before);
    expect(await stored(page)).toEqual(saved);
    await evidence(page, testInfo, "62-high-dpi-copy", copied);
  });
});
