import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import {
  validateProjectData, analyzeIntegrity as sharedAnalyzeIntegrity, checkFieldShapes as sharedCheckFieldShapes,
} from "../lib/projectValidation.js";
import { normalizeImportedProject } from "../lib/exportUtils.js";
import { buildVersionSnapshot as sharedBuildVersionSnapshot, restoreVersionSnapshot } from "../lib/versionSnapshot.js";
import { createAppTranslator, formatProjectIssue } from "../lib/i18n.js";
const tJa = createAppTranslator("ja");

import { seedData } from "../lib/seedData.js";
import { buildProjectExport } from "../lib/exportUtils.js";
import { buildHolidayMap, makeCalendar, parseISO } from "../lib/calendar.js";
import { runCPM, levelResources, buildDisplaySchedule, deriveProjectStart } from "../lib/scheduling.js";
import { detectDependencyIssues } from "../lib/dependencyIssues.js";
import {
  computeSchedule, scheduleRows, analyzeIntegrity, findParentCycles,
  checkFieldShapes, buildVersionSnapshot, applyAutoSchedule, validateProject,
} from "./cli.js";

function seedProject() {
  const s = seedData();
  return buildProjectExport(s.tasks, s.resources, s.sprints, [], false);
}

describe("computeSchedule", () => {
  it("App.jsx と同じ手順（projectStart 導出・holidayMap 範囲・runCPM）でスケジュールを計算する", () => {
    const data = seedProject();
    const r = computeSchedule(data, { respectManualPins: true, leveling: false });

    // App.jsx の cpm useMemo を忠実に再現した参照実装
    const dates = data.tasks.filter(t => t.startDate).map(t => t.startDate);
    const projectStart = dates.reduce((a, b) => (a < b ? a : b));
    const y = parseISO(projectStart).getUTCFullYear();
    const cal = makeCalendar(buildHolidayMap(y - 1, y + 6));
    const ref = runCPM(data.tasks, cal, projectStart, data.sprints);

    for (const [id, expected] of ref.result) {
      const got = r.schedule.get(id);
      expect(got.schedStart, id).toBe(expected.schedStart);
      expect(got.schedFinish, id).toBe(expected.schedFinish);
      expect(got.critical, id).toBe(expected.critical);
    }
  });

  it("leveling:auto はデータの levelingOn に従う（seed は false なので CPM 結果と一致）", () => {
    const data = seedProject();
    const off = computeSchedule(data, { leveling: false });
    const on = computeSchedule({ ...data, levelingOn: true }, { leveling: true });
    expect(off.projectEnd).toBeTruthy();
    expect(on.levelWarnings).toEqual([]);
  });

  it("seed データはスプリント矛盾・平準化警告を出さない", () => {
    const data = seedProject();
    const r = computeSchedule(data, { leveling: true });
    expect(r.sprintConflicts).toEqual([]);
    expect(r.levelWarnings).toEqual([]);
  });

  it("平準化ONでは稼働上限に合わせて延長した日程と日別割当を返し、アプリ（levelResources）と一致する", () => {
    const data = {
      tasks: [
        { id: "A", name: "A", parentId: null, order: 0, startDate: "2026-11-09", duration: 3, assigneeId: "r1", predecessors: [] },
        { id: "B", name: "B", parentId: null, order: 1, duration: 2, assigneeId: "r1", predecessors: [{ id: "A", type: "FS", lag: 0 }] },
      ],
      resources: [{ id: "r1", name: "R1", weeklyCapacity: 2, monthlyCapacity: 20 }],
      sprints: [], calendarExceptions: [], levelingOn: true,
    };
    const r = computeSchedule(data, { leveling: true });
    // 2026-11-09(月)開始・週次2人日: A は 11/09・11/10・11/16、B は同じ週の残り（11/17）と翌週（11/23 は祝日のため 11/24）
    expect(r.schedule.get("A")).toMatchObject({ schedStart: "2026-11-09", schedFinish: "2026-11-16" });
    expect(r.schedule.get("A").allocation.alloc.map(a => a.date)).toEqual(["2026-11-09", "2026-11-10", "2026-11-16"]);
    expect(r.schedule.get("B")).toMatchObject({ schedStart: "2026-11-17", schedFinish: "2026-11-24" });

    const ref = levelResources(data.tasks, r.cpm.result, data.resources, r.cal, data.sprints);
    for (const id of ["A", "B"]) {
      expect(r.schedule.get(id).schedStart).toBe(ref.placed[id].start);
      expect(r.schedule.get(id).schedFinish).toBe(ref.placed[id].finish);
      expect(r.schedule.get(id).allocation).toEqual(ref.allocations[id]);
    }
    expect(r.levelWarnings).toEqual([]);
  });

  const finishOf = (data, r, name) => scheduleRows(data, r.schedule).find(row => row.name === name).schedFinish;

  it("calendarExceptions（休日指定）を反映してタスクの終了日が後ろ倒しになる", () => {
    const data = seedProject();
    const before = computeSchedule(data, { leveling: false });
    const start = parseISO(before.projectStart);
    const exceptions = [];
    for (let i = 1; i <= 12; i++) {
      const d = new Date(start.getTime() + i * 86400000);
      const dow = d.getUTCDay();
      if (dow !== 0 && dow !== 6) exceptions.push({ date: d.toISOString().slice(0, 10), type: "holiday", name: "臨時休業" });
    }
    const edited = { ...data, calendarExceptions: exceptions };
    const after = computeSchedule(edited, { leveling: false });
    expect(finishOf(edited, after, "業務要件ヒアリング") > finishOf(data, before, "業務要件ヒアリング")).toBe(true);
  });

  it("calendarExceptions（稼働日指定）を反映してタスクの終了日が前倒しになる", () => {
    const data = seedProject();
    const before = computeSchedule(data, { leveling: false });
    const start = parseISO(before.projectStart);
    const exceptions = [];
    for (let i = 0; i <= 30; i++) {
      const d = new Date(start.getTime() + i * 86400000);
      const dow = d.getUTCDay();
      if (dow === 0 || dow === 6) exceptions.push({ date: d.toISOString().slice(0, 10), type: "workday", name: "休日出勤" });
    }
    const edited = { ...data, calendarExceptions: exceptions };
    const after = computeSchedule(edited, { leveling: false });
    expect(finishOf(edited, after, "業務要件ヒアリング") < finishOf(data, before, "業務要件ヒアリング")).toBe(true);
  });
});

describe("analyzeIntegrity", () => {
  it("正常な seed データでは issue を返さない", () => {
    expect(analyzeIntegrity(seedProject())).toEqual([]);
  });

  it("存在しない先行タスク参照を error として検出する", () => {
    const data = seedProject();
    const leaf = data.tasks.find(t => !data.tasks.some(x => x.parentId === t.id));
    leaf.predecessors = [{ id: "ghost", type: "FS", lag: 0 }];
    const issues = analyzeIntegrity(data);
    expect(issues.some(i => i.code === "predecessor-missing" && i.severity === "error")).toBe(true);
  });

  it("存在しない親タスク・担当者・スプリント参照を検出する", () => {
    const data = seedProject();
    data.tasks[1].parentId = "nope";
    data.tasks[2].assigneeId = "nobody";
    data.tasks[3].sprintIds = ["missing"];
    const codes = analyzeIntegrity(data).map(i => i.code);
    expect(codes).toContain("parent-missing");
    expect(codes).toContain("assignee-missing");
    expect(codes).toContain("sprint-missing");
  });

  it("自己依存を検出する（src/lib/dependencyIssues.js と共通。code は従来どおり self-dependency）", () => {
    const data = seedProject();
    const leaf = data.tasks.find(t => !data.tasks.some(x => x.parentId === t.id));
    leaf.predecessors = [{ id: leaf.id, type: "FS", lag: 0 }];
    const self = analyzeIntegrity(data).filter(i => i.code === "self-dependency");
    expect(self).toHaveLength(1);
    expect(self[0]).toMatchObject({ severity: "error", ids: [leaf.id] });
    expect(formatProjectIssue(tJa, self[0])).toBe(`「${leaf.name}」: 自分自身を先行タスクにしています（この依存関係は計算に使われていません）`);
  });
});

describe("analyzeIntegrity: 循環参照（src/lib/dependencyIssues.js と共通）", () => {
  it("相互依存を1件の循環として error で返す", () => {
    const data = seedProject();
    data.tasks.push(
      { id: "a", name: "A", parentId: null, order: 90, duration: 1, predecessors: [{ id: "b", type: "FS", lag: 0 }] },
      { id: "b", name: "B", parentId: null, order: 91, duration: 1, predecessors: [{ id: "a", type: "FS", lag: 0 }] },
    );
    const cycles = analyzeIntegrity(data).filter(i => i.code === "dependency-cycle");
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toMatchObject({ severity: "error", ids: ["a", "b"], path: "tasks[12].predecessors", dependencyPath: ["a", "b", "a"], blocking: false });
    expect(formatProjectIssue(tJa, cycles[0])).toBe("循環参照: 「A」→「B」→「A」");
  });

  it("グループを介した循環（AがグループGに依存し、G配下のBがAに依存）を検出する", () => {
    const data = seedProject();
    data.tasks.push(
      { id: "A", name: "A", parentId: null, order: 90, duration: 1, predecessors: [{ id: "G", type: "FS", lag: 0 }] },
      { id: "G", name: "G", parentId: null, order: 91 },
      { id: "B", name: "B", parentId: "G", order: 0, duration: 1, predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    );
    const cycles = analyzeIntegrity(data).filter(i => i.code === "dependency-cycle");
    expect(cycles).toHaveLength(1);
    expect(new Set(cycles[0].ids)).toEqual(new Set(["A", "G", "B"]));
    expect(formatProjectIssue(tJa, cycles[0])).toContain("「B」はグループ「G」の配下");
  });
});

/** App.jsx の cpm / schedule useMemo と dependencyIssues useMemo を忠実に再現した参照実装。 */
function appDependencyIssues(data, leveling) {
  const projectStart = deriveProjectStart(data.tasks, "2026-01-01");
  const y = parseISO(projectStart).getUTCFullYear();
  const cal = makeCalendar(buildHolidayMap(y - 1, y + 6), data.calendarExceptions || []);
  const cpm = runCPM(data.tasks, cal, projectStart, data.sprints);
  const { schedule } = buildDisplaySchedule(data.tasks, cpm.result, data.resources, cal, data.sprints, { leveling });
  return detectDependencyIssues(data.tasks, schedule, cal);
}

/** 4種類の依存関係の矛盾（＋自己依存）をすべて含むプロジェクト。 */
function conflictingProject() {
  const t = (o) => ({ parentId: null, duration: 1, predecessors: [], ...o });
  const fs = (id) => [{ id, type: "FS", lag: 0 }];
  const tasks = [
    t({ id: "design", name: "基本設計", order: 0, startDate: "2026-09-01", duration: 5, assigneeId: "r1" }),
    // 開始日との矛盾: 基本設計（〜9/7）の終了前に開始している
    t({ id: "impl", name: "実装", order: 1, startDate: "2026-09-03", duration: 3, assigneeId: "r1", predecessors: fs("design") }),
    // 着手済みなので開始日との矛盾としては警告しない
    t({ id: "doc", name: "マニュアル作成", order: 2, startDate: "2026-09-02", duration: 2, progress: 50, predecessors: fs("design") }),
    // 固定マイルストーンの期日超過: 実装の終了より前の期日
    t({ id: "ms", name: "リリース判定", order: 3, duration: 0, milestone: true, milestoneMode: "fixed", fixedDate: "2026-09-04", startDate: "2026-09-04", predecessors: fs("impl") }),
    // グループを介した循環: review がグループ qa に依存し、qa 配下の test が review に依存
    t({ id: "review", name: "レビュー", order: 4, startDate: "2026-09-10", predecessors: fs("qa") }),
    t({ id: "qa", name: "品質保証", order: 5 }),
    t({ id: "test", name: "テスト", parentId: "qa", order: 0, startDate: "2026-09-11", predecessors: fs("review") }),
    // 存在しない先行タスク
    t({ id: "deploy", name: "デプロイ", order: 6, startDate: "2026-09-20", predecessors: fs("deleted-task") }),
    // 自己依存
    t({ id: "ops", name: "運用設計", order: 7, startDate: "2026-09-21", predecessors: fs("ops") }),
  ];
  const resources = [{ id: "r1", name: "佐藤", weeklyCapacity: 5, monthlyCapacity: 20 }];
  return buildProjectExport(tasks, resources, [], [], false);
}

describe("validateProject（validate コマンドの本体）", () => {
  const first = { id: "build", type: "FS", lag: 1 };
  const later = { id: "build", type: "SS", lag: 15 };
  function parallelPlan(extra = {}) {
    return buildProjectExport([
      { id: "build", name: "Build", parentId: null, order: 0, duration: 1, startDate: "2027-04-01" },
      { id: "work", name: "Package", parentId: null, order: 1, duration: 1, startDate: "2027-04-13",
        predecessors: [first, later], ...extra },
    ], [], [], [], false);
  }

  it("points to the condition that failed, not the first link from the same source", () => {
    for (const fixed of [false, true]) {
      const plan = parallelPlan(fixed ? { milestone: true, milestoneMode: "fixed", duration: 0, fixedDate: "2027-04-13" } : {});
      const before = JSON.stringify(plan);
      const code = fixed ? "fixed-milestone-overrun" : "dependency-violation";
      const expected = { code, path: "tasks[1].predecessors[1].id", ids: ["work"], requiredDate: "2027-04-22" };
      for (const leveling of fixed ? [false, true] : [false]) {
        const report = validateProject(plan, { leveling });
        expect(report.issues).toMatchObject([expected]);
        expect(computeSchedule(plan, { leveling, respectManualPins: true }).dependencyIssues).toMatchObject([expected]);
        expect(report.issues[0]).not.toHaveProperty("predecessorIndex");
      }
      expect(JSON.stringify(plan)).toBe(before);
      plan.tasks[1].predecessors.reverse();
      expect(validateProject(plan).issues[0].path).toBe("tasks[1].predecessors[0].id");
    }
  });

  it("reports an inherited link at its group while keeping the affected child's name and ID", () => {
    const plan = parallelPlan({ parentId: "group", predecessors: [first] });
    plan.tasks.push({ id: "group", name: "Batch", parentId: null, order: 1, predecessors: [first, later] });
    const issue = validateProject(plan).issues.find(i => i.code === "dependency-violation");
    expect(issue).toMatchObject({ path: "tasks[2].predecessors[1].id", ids: ["work"],
      params: { label: "SS+15", subjectName: "Package" } });
    expect(issue).not.toHaveProperty("predecessorOwnerId");
  });

  it("keeps the original slot on series defaults and on individual dates after expansion", () => {
    const plan = parallelPlan({ recurrence: { frequency: "daily", interval: 1, endDate: "2027-04-14" },
      occurrenceOverrides: { "2027-04-14": { predecessors: [first, first, later] } },
    });
    const issues = validateProject(plan).issues.filter(i => i.code === "dependency-violation");
    expect(issues.map(i => [i.params.occurrenceDate, i.path])).toEqual([
      ["2027-04-13", "tasks[1].predecessors[1].id"],
      ["2027-04-14", "tasks[1].occurrenceOverrides.2027-04-14.predecessors[2].id"],
    ]);
  });

  it("正常な seed データでは、平準化 ON/OFF のどちらでも issue を返さない", () => {
    for (const leveling of [false, true]) {
      const r = validateProject(seedProject(), { leveling });
      expect(r.issues, `leveling=${leveling}`).toEqual([]);
      expect(r.valid).toBe(true);
      expect(r.scheduleChecks).toEqual({ performed: true, leveling });
    }
  });

  it("4種類の依存関係の矛盾を検出し、開始日との矛盾・期日超過は warning として valid を妨げない", () => {
    const r = validateProject(conflictingProject(), { leveling: false });
    const codes = r.issues.map(i => `${i.code}:${i.ids.join(",")}`);
    expect(codes).toEqual(expect.arrayContaining([
      "dependency-cycle:review,qa,test",
      "predecessor-missing:deploy",
      "self-dependency:ops",
      "dependency-violation:impl",
      "fixed-milestone-overrun:ms",
    ]));
    expect(codes.some(c => c.endsWith(":doc"))).toBe(false); // 着手済み
    const violation = r.issues.find(i => i.code === "dependency-violation");
    expect(violation.severity).toBe("warning");
    expect(violation.message).toBe("「実装」: 先行「基本設計」（FS）の条件では 2026/09/08 以降に開始する必要がありますが、2026/09/03 に開始しています");
    expect(r.valid).toBe(false); // 循環参照・存在しない先行タスクは error
  });

  for (const leveling of [false, true]) {
    it(`アプリ（App.jsx）と同じ判定結果になる（平準化${leveling ? "ON" : "OFF"}）`, () => {
      const data = conflictingProject();
      // validate は参照整合性（循環・存在しない先行）を先に、日程の検査を後に並べるため、順序は問わず比較する。
      const key = i => `${i.code}:${i.ids.join(",")}`;
      const app = appDependencyIssues(data, leveling).map(i => ({ code: i.code, ids: i.ids, severity: i.severity })).sort((a, b) => key(a).localeCompare(key(b)));
      const cliCodes = new Set(["dependency-cycle", "self-dependency", "predecessor-missing", "dependency-violation", "fixed-milestone-overrun"]);
      const cli = validateProject(data, { leveling }).issues
        .filter(i => cliCodes.has(i.code))
        .map(i => ({ code: i.code, ids: i.ids, severity: i.severity }))
        .sort((a, b) => key(a).localeCompare(key(b)));
      expect(cli).toEqual(app);
      // 期日超過は平準化 ON/OFF に関わらず出る
      expect(cli.some(i => i.code === "fixed-milestone-overrun")).toBe(true);
    });
  }

  it("computeSchedule（recalc / plan / explain）もアプリと同じ一覧を dependencyIssues として返す", () => {
    const data = conflictingProject();
    const r = computeSchedule(data, { leveling: false });
    expect(r.dependencyIssues.map(i => i.code)).toEqual(appDependencyIssues(data, false).map(i => i.code));
    expect(r.levelWarnings).toEqual([]);
  });

  it("親子関係の循環があるときは、日程に関する検査を行わず理由を返す", () => {
    const data = seedProject();
    data.tasks.push({ id: "p1", name: "P1", parentId: "p2", order: 0 }, { id: "p2", name: "P2", parentId: "p1", order: 0 });
    const r = validateProject(data, { leveling: false });
    expect(r.issues.some(i => i.code === "parent-cycle")).toBe(true);
    expect(r.scheduleChecks.performed).toBe(false);
    expect(r.scheduleChecks.reason).toContain("parent-cycle");
  });

  it("「自動スケジューリング実行」（applyAutoSchedule）後は、開始日との矛盾が出ない", () => {
    const data = conflictingProject();
    data.tasks = data.tasks.filter(t => !["review", "qa", "test", "deploy", "ops"].includes(t.id)); // 循環・存在しない先行・自己依存を除く
    for (const leveling of [false, true]) {
      const projectStart = deriveProjectStart(data.tasks);
      const y = parseISO(projectStart).getUTCFullYear();
      const cal = makeCalendar(buildHolidayMap(y - 1, y + 6));
      const { tasks } = applyAutoSchedule(data, projectStart, cal, { leveling });
      const r = validateProject({ ...data, tasks }, { leveling });
      expect(r.issues.map(i => i.code), `leveling=${leveling}`).toEqual(["fixed-milestone-overrun"]);
    }
  });
});

describe("findParentCycles", () => {
  it("循環が無ければ空", () => {
    expect(findParentCycles(seedProject().tasks)).toEqual([]);
  });

  it("自己親を検出する", () => {
    expect(findParentCycles([{ id: "a", parentId: "a" }])).toEqual([["a"]]);
  });

  it("相互の親子参照を検出する", () => {
    const cycles = findParentCycles([
      { id: "a", parentId: "b" },
      { id: "b", parentId: "a" },
    ]);
    expect(cycles.length).toBe(1);
    expect(new Set(cycles[0])).toEqual(new Set(["a", "b"]));
  });
});

describe("checkFieldShapes", () => {
  it("正常な seed データでは issue を返さない", () => {
    expect(checkFieldShapes(seedProject())).toEqual([]);
  });

  it("id 欠落・不正な日付・非数値の工数・不正な依存タイプを error として検出する", () => {
    const data = seedProject();
    data.tasks.push({ name: "no id", parentId: null, order: 99 });
    data.tasks[1].startDate = "garbage";
    data.tasks[2].duration = "five";
    data.tasks[3].predecessors = [{ id: "x", type: "XX", lag: 0 }];
    const codes = checkFieldShapes(data).map(i => i.code);
    expect(codes).toContain("task-id-invalid");
    expect(codes).toContain("task-startDate-invalid");
    expect(codes).toContain("task-duration-invalid");
    expect(codes).toContain("dependency-type-invalid");
  });

  it("不正な日付を含むと analyzeIntegrity は error を返し validate をブロックできる", () => {
    const data = seedProject();
    data.tasks[0].startDate = "2026-13-40";
    const issues = analyzeIntegrity(data);
    expect(issues.some(i => i.severity === "error" && i.code === "task-startDate-invalid")).toBe(true);
  });

  it("親子循環を analyzeIntegrity が error として報告する", () => {
    const data = seedProject();
    data.tasks[0].parentId = data.tasks[0].id;
    expect(analyzeIntegrity(data).some(i => i.code === "parent-cycle")).toBe(true);
  });

  it("不正な calendarExceptions（日付書式・type）を error として検出する", () => {
    const data = seedProject();
    data.calendarExceptions = [
      { date: "2026-13-40", type: "holiday" },
      { date: "2026-05-01", type: "invalid" },
    ];
    const codes = checkFieldShapes(data).map(i => i.code);
    expect(codes).toContain("calendar-exception-date-invalid");
    expect(codes).toContain("calendar-exception-type-invalid");
  });

  it("配列でない calendarExceptions を error として検出する", () => {
    const data = { ...seedProject(), calendarExceptions: {} };
    expect(checkFieldShapes(data).map(i => i.code)).toContain("calendarExceptions-invalid");
  });

  it("同一日の休日＋稼働日を warning として報告する", () => {
    const data = seedProject();
    data.calendarExceptions = [
      { date: "2026-05-01", type: "holiday", name: "休日" },
      { date: "2026-05-01", type: "workday", name: "稼働" },
    ];
    expect(analyzeIntegrity(data).some(i => i.code === "calendar-exception-conflict" && i.severity === "warning")).toBe(true);
  });
});

describe("buildVersionSnapshot", () => {
  it("uses the same snapshot builder as the UI", () => {
    expect(buildVersionSnapshot).toBe(sharedBuildVersionSnapshot);
  });

  it.each([true, false])("saves and restores the original leveling condition %s", levelingOn => {
    const data = { ...seedProject(), levelingOn };
    const before = computeSchedule(data, { leveling: levelingOn });
    const version = buildVersionSnapshot(data, before.schedule, "Before adjustment");
    expect(version.rawLevelingOn).toBe(levelingOn);
    const restored = restoreVersionSnapshot(version, !levelingOn);
    expect(computeSchedule(restored, { leveling: restored.levelingOn }).schedule).toEqual(before.schedule);
  });

  it("App.jsx saveVersion と同じ構造（比較用 tasks ＋ 復元用 raw* ＋ 各フラグ）を返す", () => {
    const data = seedProject();
    const r = computeSchedule(data, { leveling: false });
    const v = buildVersionSnapshot(data, r.schedule, "テスト");

    expect(v).toMatchObject({ name: "テスト", hasWbsInfo: true, hasFullSnapshot: true });
    expect(typeof v.id).toBe("string");
    expect(typeof v.createdAt).toBe("number");
    expect(v.tasks.length).toBe(data.tasks.length);
    expect(v.tasks[0]).toHaveProperty("wbsNo");
    expect(v.tasks[0]).toHaveProperty("schedStart");
    expect(v.rawTasks.length).toBe(data.tasks.length);
    expect(Array.isArray(v.rawResources)).toBe(true);
    expect(Array.isArray(v.rawSprints)).toBe(true);
    expect(Array.isArray(v.rawCalendarExceptions)).toBe(true);
    expect(normalizeImportedProject({ ...data, versions: [v] }).versions[0]).toEqual(JSON.parse(JSON.stringify(v)));
    expect(checkFieldShapes(data)).toEqual([]); // Snapshot requirements do not leak into normal task validation.
  });

  it("rawCalendarExceptions にカレンダー例外を含める", () => {
    const data = seedProject();
    data.calendarExceptions = [{ date: "2026-05-01", type: "holiday", name: "創立記念日" }];
    const r = computeSchedule(data, { leveling: false });
    const v = buildVersionSnapshot(data, r.schedule, "テスト");
    expect(v.rawCalendarExceptions).toEqual([{ date: "2026-05-01", type: "holiday", name: "創立記念日" }]);
  });
});

describe("applyAutoSchedule", () => {
  it.each([[1, 20], [5, 1]])("割当不成立後の書き戻しと表示再計算で日付が先送りされ続けない（週%s・月%s）", (weeklyCapacity, monthlyCapacity) => {
    // 探索上限（2,000稼働日）内に割り当てきれない大きな工数
    let data = {
      tasks: [{ id: "T", name: "大きなタスク", parentId: null, order: 0, startDate: "2026-09-16", duration: 500, assigneeId: "r1", progress: 0, predecessors: [] }],
      resources: [{ id: "r1", name: "担当者1", weeklyCapacity, monthlyCapacity }],
      sprints: [], calendarExceptions: [], levelingOn: true,
    };
    for (let i = 0; i < 3; i++) {
      const before = computeSchedule(data, { leveling: true });
      const applied = applyAutoSchedule(data, before.projectStart, before.cal, { leveling: true });
      expect(applied.tasks[0].startDate).toBe("2026-09-16");
      data = { ...data, tasks: applied.tasks };
      const after = computeSchedule(data, { leveling: true });
      expect(after.schedule.get("T").schedStart).toBe("2026-09-16");
      expect(after.levelWarnings).toHaveLength(1);
      expect(after.levelWarnings[0]).toContain("稼働上限を超過");
    }
  });

  it("固定マイルストーン以外のリーフの startDate を CPM 最短へ書き戻す（グループは対象外）", () => {
    const data = seedProject();
    const projectStart = data.tasks.filter(t => t.startDate).map(t => t.startDate).reduce((a, b) => (a < b ? a : b));
    const y = parseISO(projectStart).getUTCFullYear();
    const cal = makeCalendar(buildHolidayMap(y - 1, y + 6));

    const { tasks, changed } = applyAutoSchedule(data, projectStart, cal);
    const groupIds = new Set(data.tasks.filter(t => data.tasks.some(x => x.parentId === t.id)).map(t => t.id));
    for (const c of changed) expect(groupIds.has(c.id)).toBe(false);

    // 冪等性: 書き戻し済みデータに再適用しても startDate は動かない
    const again = applyAutoSchedule({ ...data, tasks }, projectStart, cal);
    expect(again.changed).toEqual([]);
    expect(again.converged).toBe(true);
    expect(applyAutoSchedule(data, projectStart, cal, { leveling: true }).converged).toBe(true);
  });

  it("leveling:true では平準化後の配置日を書き戻す（着手済みにしても表示が戻らない）", () => {
    const cal = makeCalendar(buildHolidayMap(2023, 2025));
    const data = {
      tasks: [
        { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
        { id: "T2", name: "T2", parentId: null, order: 1, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
      ],
      resources: [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }],
      sprints: [], versions: [], levelingOn: true, calendarExceptions: [],
    };
    const { tasks } = applyAutoSchedule(data, "2024-01-09", cal, { leveling: true });
    expect(tasks.find(t => t.id === "T2").startDate).toBe("2024-01-12");

    // leveling を渡さなければ従来通り CPM 最短（1/9）が書き戻る
    const plain = applyAutoSchedule(data, "2024-01-09", cal);
    expect(plain.tasks.find(t => t.id === "T2").startDate).toBe("2024-01-09");
  });

  it("固定マイルストーンも App.jsx runScheduling と同じく書き戻す（startDate が fixedDate 由来になる）", () => {
    // App のボタンと結果をずらさないため、CLI 側でも固定マイルストーンを特別扱いしない。
    const data = seedProject();
    const ms = data.tasks.find(t => t.milestone && t.milestoneMode === "fixed" && t.fixedDate);
    expect(ms).toBeTruthy();
    ms.startDate = "2000-01-01"; // わざとずらす
    const projectStart = "2026-08-01";
    const y = parseISO(projectStart).getUTCFullYear();
    const cal = makeCalendar(buildHolidayMap(y - 1, y + 6));

    const { tasks, changed } = applyAutoSchedule(data, projectStart, cal);
    const written = tasks.find(t => t.id === ms.id);
    expect(written.startDate).toBe(ms.fixedDate);
    expect(changed.some(c => c.id === ms.id)).toBe(true);
  });
});


describe("shared UI/CLI project validation", () => {
  const temporaryDirectories = [];
  afterEach(() => {
    temporaryDirectories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true }));
  });
  function runCli(data, command = "validate") {
    const directory = mkdtempSync(join(tmpdir(), "scheduler-validation-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "project.json");
    const text = JSON.stringify(data);
    writeFileSync(path, text);
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./cli.js", import.meta.url)), command, path], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    expect(readFileSync(path, "utf8")).toBe(text); // CLI remains read-only even on failure
    return { ...result, report: JSON.parse(result.stdout) };
  }
  const signature = issues => issues.map(({ severity, code, path, blocking, params }) => ({ severity, code, path, params, ...(blocking === undefined ? {} : { blocking }) }));

  it("exports the exact shared functions instead of maintaining a CLI-specific copy", () => {
    expect(analyzeIntegrity).toBe(sharedAnalyzeIntegrity);
    expect(checkFieldShapes).toBe(sharedCheckFieldShapes);
  });

  it.each([true, false])("plan snapshots the original leveling %s even when the proposal switches it", levelingOn => {
    const directory = mkdtempSync(join(tmpdir(), "scheduler-snapshot-"));
    temporaryDirectories.push(directory);
    const original = { ...seedProject(), levelingOn };
    const edited = { ...original, levelingOn: !levelingOn };
    const originalPath = join(directory, "original.json"), editedPath = join(directory, "edited.json");
    writeFileSync(originalPath, JSON.stringify(original));
    writeFileSync(editedPath, JSON.stringify(edited));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./cli.js", import.meta.url)), "plan", originalPath, editedPath, "--leveling", levelingOn ? "off" : "on"], { encoding: "utf8" });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ ok: true, command: "plan", proposed: { levelingOn: !levelingOn } });
    expect(report.proposed.versions[0].rawLevelingOn).toBe(levelingOn);
    const restored = restoreVersionSnapshot(report.proposed.versions[0], !levelingOn);
    expect(computeSchedule(restored, { leveling: restored.levelingOn }).schedule).toEqual(computeSchedule(original, { leveling: levelingOn }).schedule);
    expect(readFileSync(originalPath, "utf8")).toBe(JSON.stringify(original));
    expect(readFileSync(editedPath, "utf8")).toBe(JSON.stringify(edited));
  });

  it.each([
    ["null task", data => { data.tasks = [null]; }],
    ["invalid project name", data => { data.projectName = {}; }],
    ["bad number", data => { data.tasks[0].duration = "one"; }],
    ["duplicate IDs", data => { data.resources.push({ ...data.resources[0] }); }],
    ["missing predecessor", data => { data.tasks[1].predecessors = [{ id: "missing", type: "FS", lag: 0 }]; }],
    ["broken version raw data", data => { data.versions = [{ id: "v1", name: "Bad", createdAt: 1, tasks: [], rawTasks: [null] }]; }],
    ["invalid snapshot leveling", data => { data.versions = [buildVersionSnapshot(data, new Map(), "Bad")]; data.versions[0].rawLevelingOn = "true"; }],
    ["bad top-level schema", data => { data.schemaVersion = 2; }],
  ])("reports identical common issues for %s in UI normalization and CLI stdout", (_, mutate) => {
    const data = seedProject();
    mutate(data);
    const expected = validateProjectData(data);
    let error;
    try { normalizeImportedProject(data); } catch (caught) { error = caught; }
    expect(signature(error.issues)).toEqual(signature(expected));
    const { status, report } = runCli(data);
    expect(status).toBe(0); // validation findings are a successful CLI report
    expect(report).toMatchObject({ ok: true, command: "validate", valid: false });
    expect(signature(report.issues)).toEqual(signature(expected));
  });

  it("accepts repairable schedule errors on import while retaining CLI error severity", () => {
    const data = seedProject();
    const leaf = data.tasks.find(task => !data.tasks.some(child => child.parentId === task.id));
    leaf.predecessors = [{ id: leaf.id, type: "FS", lag: 0 }];
    expect(() => normalizeImportedProject(data)).not.toThrow();
    const expected = validateProjectData(data);
    const { report } = runCli(data);
    expect(report.valid).toBe(false);
    expect(signature(report.issues.filter(item => !["dependency-violation", "fixed-milestone-overrun"].includes(item.code)))).toEqual(signature(expected));
    expect(report.issues.find(item => item.code === "self-dependency")).toMatchObject({ severity: "error", blocking: false });
  });

  it("recalc refuses malformed data before schedule computation and includes the same issues", () => {
    const data = seedProject();
    data.tasks = [null];
    const { status, report } = runCli(data, "recalc");
    expect(status).toBe(1);
    expect(report.ok).toBe(false);
    expect(signature(report.issues)).toEqual(signature(validateProjectData(data)));
  });
});

describe("displayed project finish", () => {
  it.each([false, true])("uses the final rows, not a stale milestone start, leveling=%s", leveling => {
    const data = buildProjectExport([
      { id: "design", name: "Design", parentId: null, order: 0, startDate: "2027-04-06", duration: 1 },
      { id: "sign", name: "Sign", parentId: null, order: 1, startDate: "2027-04-19", duration: 0,
        milestone: true, milestoneMode: "fixed", fixedDate: "2027-04-07",
        predecessors: [{ id: "design", type: "FS", lag: 0 }] },
    ], [], [], [], leveling);
    const result = computeSchedule(data, { leveling });
    expect(result.cpm.projectEnd).toBe("2027-04-19");
    expect(result.projectEnd).toBe(leveling ? "2027-04-19" : "2027-04-07");
    expect(result.projectEnd).toBe(result.schedule.get("sign").schedFinish);
    expect(data.tasks[1].startDate).toBe("2027-04-19");
  });

  it("falls back to the calculation anchor when no rows are scheduled", () => {
    const data = buildProjectExport([], [], [], [], false);
    const result = computeSchedule(data);
    expect(result.projectEnd).toBe(result.projectStart);
  });
});

describe("recurring task CLI parity", () => {
  it.each([false, true])("reports the actual finish when the only occurrence moves before its origin, leveling=%s", leveling => {
    const tasks = [{ id: "series", name: "Moved review", parentId: null, order: 0, startDate: "2024-01-10", duration: 1,
      recurrence: { frequency: "daily", interval: 1, endDate: "2024-01-10" },
      occurrenceOverrides: { "2024-01-10": { startDate: "2024-01-01" } }, predecessors: [] }];
    const original = buildProjectExport(tasks, [], [], [], leveling);
    const computed = computeSchedule(original, { leveling });
    expect(computed.projectStart).toBe("2024-01-10");
    expect(computed.cpm.projectEnd).toBe("2024-01-01");
    expect(computed.projectEnd).toBe("2024-01-01");
    expect(scheduleRows(original, computed.schedule)[0].schedFinish).toBe("2024-01-01");
    expect(original.tasks[0].startDate).toBe("2024-01-10");
  });
  const data = () => buildProjectExport([
    { id: "series", name: "Monthly review", parentId: null, order: 0, startDate: "2024-01-31", duration: 1,
      recurrence: { frequency: "monthly", interval: 1, monthDay: "end", endDate: "2024-03-31" },
      occurrenceOverrides: { "2024-02-29": { startDate: "2024-03-02", endDate: "2024-03-03" } }, predecessors: [] },
    { id: "next", name: "Follow up", parentId: null, order: 1, startDate: "2024-01-01", duration: 1,
      predecessors: [{ id: "series", occurrenceDate: "2024-02-29", type: "FS", lag: 0 }] },
  ], [], [], [], false);
  it.each([false, true])("shows each fixed occurrence and never rewrites rules with leveling=%s", leveling => {
    const original = data();
    const before = JSON.stringify(original);
    const computed = computeSchedule(original, { leveling });
    const rows = scheduleRows(original, computed.schedule);
    expect(rows).toHaveLength(2);
    expect(rows[0].occurrences).toHaveLength(3);
    expect(rows[0].occurrences[1]).toMatchObject({ occurrenceDate: "2024-02-29", schedStart: "2024-03-02", schedFinish: "2024-03-03" });
    const applied = applyAutoSchedule(original, computed.projectStart, computed.cal, { leveling });
    expect(applied.tasks[0]).toEqual(original.tasks[0]);
    expect(applied.changed.some(change => change.id === "series")).toBe(false);
    const next = { ...original, tasks: applied.tasks };
    const recalc = computeSchedule(next, { leveling });
    expect(scheduleRows(next, recalc.schedule)[0].occurrences).toEqual(rows[0].occurrences);
    expect(JSON.stringify(original)).toBe(before);
  });
  it("preserves individual overrides through shared version snapshots and restoration", () => {
    const original = data();
    const computed = computeSchedule(original);
    const saved = sharedBuildVersionSnapshot(original, computed.schedule, "Before edit");
    const restored = restoreVersionSnapshot(saved, true);
    expect(restored.tasks).toEqual(original.tasks);
    expect(saved.tasks[0].occurrences).toHaveLength(3);
  });
});

it("can export and restore snapshots of a valid empty recurrence", () => {
  const tasks = [{ id: "empty", name: "Empty period", parentId: null, order: 0, startDate: "2024-01-31", duration: 1,
    recurrence: { frequency: "monthly", interval: 1, monthDay: "start", endDate: "2024-01-31" } }];
  const data = buildProjectExport(tasks, [], [], [], false);
  const computed = computeSchedule(data);
  const snapshot = sharedBuildVersionSnapshot(data, computed.schedule, "Empty series");
  const exported = buildProjectExport(tasks, [], [], [snapshot]);
  expect(() => normalizeImportedProject(exported)).not.toThrow();
  expect(exported.versions[0].tasks[0].occurrences).toEqual([]);
  expect(computed.dependencyIssues.some(i => i.code === "recurrence-empty")).toBe(true);
});

describe("recurrence-aware explain command", () => {
  const directories = [];
  afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
  const run = (taskId, occurrence, inputTasks) => {
    const tasks = inputTasks || [
      { id: "s", name: "Series", parentId: null, order: 0, startDate: "2026-10-13", duration: 1,
        recurrence: { frequency: "weekly", interval: 1, endDate: "2026-10-27" },
        occurrenceOverrides: { "2026-10-20": { startDate: "2026-10-21", endDate: "2026-10-21", predecessors: [{ id: "lead", type: "SS", lag: 1 }] } } },
      { id: "after", name: "After", parentId: null, order: 1, duration: 1, predecessors: [{ id: "s", occurrenceDate: "2026-10-20", type: "FS", lag: 0 }] },
      { id: "lead", name: "Lead", parentId: null, order: 2, startDate: "2026-10-13", duration: 1 },
    ];
    const directory = mkdtempSync(join(tmpdir(), "scheduler-explain-recurrence-")); directories.push(directory);
    const path = join(directory, "project.json");
    writeFileSync(path, JSON.stringify(buildProjectExport(tasks, [], [], [])));
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./cli.js", import.meta.url)), "explain", path, "--task", taskId, ...(occurrence ? ["--occurrence", occurrence] : [])], { encoding: "utf8" });
    expect(result.stderr).toBe("");
    return { status: result.status, report: JSON.parse(result.stdout) };
  };
  it("explains selected predecessor dates rather than the series aggregate", () => {
    const { status, report } = run("after");
    expect(status).toBe(0);
    expect(report.predecessors[0]).toMatchObject({ id: "s", occurrenceDate: "2026-10-20", predFinish: "2026-10-21", impliedStart: "2026-10-22" });
  });
  it("explains one fixed occurrence using its original identity and override dependencies", () => {
    const { status, report } = run("s", "2026-10-20");
    expect(status).toBe(0);
    expect(report.task).toMatchObject({ id: "s", occurrenceDate: "2026-10-20" });
    expect(report.schedule.schedStart).toBe("2026-10-21");
    expect(report.predecessors[0].id).toBe("lead");
    expect(report.drivers.pinnedReason).toContain("移動しない");
  });
  it("returns all occurrence dates for a series and reports absent original dates", () => {
    expect(run("s").report.schedule.occurrences).toHaveLength(3);
    const missing = run("s", "2026-10-21");
    expect(missing.status).toBe(1);
    expect(missing.report.error).toContain("対象期間内の回が見つかりません");
  });
  it.each(["FF", "SF"])("keeps a fixed Sunday %s requirement on Sunday", type => {
    const tasks = [
      { id: "s", name: "Sunday", parentId: null, order: 0, startDate: "2026-10-18", duration: 1,
        recurrence: { frequency: "weekly", interval: 1, endDate: "2026-10-18" } },
      { id: "next", name: "Next", parentId: null, order: 1, startDate: "2026-10-18", duration: 1,
        recurrence: { frequency: "weekly", interval: 1, endDate: "2026-10-18" },
        predecessors: [{ id: "s", occurrenceDate: "2026-10-18", type, lag: 0 }] },
    ];
    const { status, report } = run("next", "2026-10-18", tasks);
    expect(status).toBe(0);
    expect(report.predecessors[0]).toMatchObject({ requiredSide: "finish", requiredDate: "2026-10-18", impliedStart: null });
    expect(report.dependencyIssues).toEqual([]);
  });
});

describe("read-only CLI reports", () => {
  const directories = [];
  afterEach(() => directories.splice(0).forEach(path => rmSync(path, { recursive: true, force: true })));
  const project = () => buildProjectExport([
    { id: "series", name: "Review", parentId: null, order: 0, startDate: "2026-10-13", duration: 1, progress: 50,
      recurrence: { frequency: "weekly", interval: 1, endDate: "2026-10-27" },
      occurrenceOverrides: {
        "2026-10-13": { progress: 100 },
        "2026-10-20": { progress: 50, skipped: false, extension: { keep: true } },
        "2026-10-27": { progress: 0 },
        "2020-10-13": { progress: 75, skipped: true },
      }, extension: "keep",
    },
  ], [], [], []);
  function run(command, projects, opts = [], expectedStatus = 0) {
    const directory = mkdtempSync(join(tmpdir(), "scheduler-report-"));
    directories.push(directory);
    const paths = projects.map((data, i) => {
      const path = join(directory, `project-${i}.json`);
      writeFileSync(path, JSON.stringify(data));
      return path;
    });
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./cli.js", import.meta.url)), command, ...paths, ...opts], { encoding: "utf8" });
    expect(result.status).toBe(expectedStatus);
    expect(result.stderr).toBe("");
    paths.forEach((path, i) => expect(readFileSync(path, "utf8")).toBe(JSON.stringify(projects[i])));
    return JSON.parse(result.stdout);
  }

  it.each(["FF", "SF"])("explains %s on a fixed non-working date without moving the driver", type => {
    const date = "2027-04-07";
    const dep = { id: "s", occurrenceDate: date, type, lag: 0 };
    const plan = buildProjectExport([
      { id: "s", name: "Inspection", order: 0, parentId: null, startDate: date, duration: 1,
        recurrence: { frequency: "weekly", interval: 1, endDate: date } },
      { id: "gate", name: "Gate", order: 1, parentId: null, startDate: date, duration: 0, milestone: true,
        milestoneMode: "fixed", fixedDate: date, predecessors: [dep] },
      { id: "flex", name: "Flexible", order: 2, parentId: null, duration: 0, milestone: true,
        milestoneMode: "flexible", predecessors: [dep] },
    ], [], [], [], false, [{ date, type: "holiday" }]);
    for (const leveling of ["off", "on"]) {
      const explain = id => run("explain", [plan], ["--task", id, "--leveling", leveling]);
      const gate = explain("gate");
      expect(gate.schedule.schedStart).toBe(date);
      expect(gate.predecessors[0]).toMatchObject({ requiredSide: "finish", requiredDate: date, impliedStart: date });
      expect(gate.drivers.bindingPredecessor.impliedStart).toBe(date);
      expect(gate.dependencyIssues).toEqual([]);
      const flex = explain("flex");
      expect(flex.predecessors[0]).toMatchObject({ requiredDate: date, impliedStart: "2027-04-08" });
      expect(flex.schedule.schedStart).toBe("2027-04-08");
    }
  });

  it("distinguishes the sprint floor from a matching fixed date and progress without a start", () => {
    const date = "2027-04-12";
    const plan = buildProjectExport([
      { id: "anchor", name: "Start", order: 0, parentId: null, startDate: "2027-04-01", duration: 1 },
      { id: "gate", name: "Gate", order: 1, parentId: null, duration: 0, milestone: true,
        milestoneMode: "fixed", fixedDate: date, sprintIds: ["s"] },
      { id: "undated", name: "Work", order: 2, parentId: null, startDate: "", duration: 1, progress: 15, sprintIds: ["s"] },
      { id: "started", name: "Started", order: 3, parentId: null, startDate: "2027-04-02", duration: 1, progress: 15, sprintIds: ["s"] },
    ], [], [{ id: "s", name: "Sprint", order: 0, startDate: date, endDate: "2027-04-16" }]);
    const explain = id => run("explain", [plan], ["--task", id]);
    const gate = explain("gate");
    expect(gate.schedule.schedStart).toBe(date);
    expect(gate.drivers.sprintFloorApplied).toBe(false);
    const work = explain("undated");
    expect(work.schedule.schedStart).toBe(date);
    expect(work.drivers).toMatchObject({ pinned: false, pinnedReason: null, sprintFloor: date, sprintFloorApplied: true });
    const started = explain("started");
    expect(started.schedule.schedStart).toBe("2027-04-02");
    expect(started.drivers).toMatchObject({ pinned: true, pinnedReason: expect.any(String), sprintFloorApplied: false });
  });

  it("explains a milestone parent from its children without applying its inactive leaf constraints", () => {
    const parent = {
      id: "gate", name: "Gate", order: 0, parentId: null, startDate: "2027-04-30", duration: 0, progress: 100,
      milestone: true, milestoneMode: "fixed", fixedDate: "2027-04-30", sprintIds: ["s"],
    };
    const child = { id: "work", name: "Delivery", order: 1, parentId: "gate", startDate: "2027-04-01", duration: 5, progress: 50 };
    const sprints = [{ id: "s", name: "Later", order: 0, startDate: "2027-04-26", endDate: "2027-04-30" }];
    const explain = tasks => run("explain", [buildProjectExport(tasks, [], sprints)], ["--task", "gate"]);
    const summary = explain([parent, child]);
    expect(summary.schedule).toMatchObject({ schedStart: "2027-04-01", schedFinish: "2027-04-07", progress: 50 });
    expect(summary.task).toMatchObject({ milestone: true, fixedDate: "2027-04-30", progress: 100 });
    expect(summary.drivers).toMatchObject({
      pinned: false, pinnedReason: null, fixedMilestoneBackward: false, sprintFloor: null, sprintFloorApplied: false,
    });
    const leaf = explain([parent, { ...child, parentId: null }]);
    expect(leaf.schedule.schedFinish).toBe("2027-04-30");
    expect(leaf.drivers.fixedMilestoneBackward).toBe(true);
  });

  it("honors explicit leveling and only writes dates back with a bare reschedule flag", () => {
    const plan = buildProjectExport([
      { id: "a", name: "Design", order: 0, parentId: null, startDate: "2027-03-01", duration: 2 },
      { id: "b", name: "Check", order: 1, parentId: null, startDate: "2027-03-10", duration: 1, predecessors: [{ id: "a", type: "FS", lag: 0 }] },
    ], [], [], [], true);
    for (const args of [["--leveling=off"], ["--leveling", "off"]]) {
      const adjusted = run("plan", [plan, plan], args);
      expect(adjusted.conditions).toMatchObject({ mode: "adjust", levelingSource: "override" });
      expect(adjusted.proposed.levelingOn).toBe(false);
      expect(adjusted.proposed.tasks[1].startDate).toBe("2027-03-10");
      const scheduled = run("plan", [plan, plan], ["--reschedule", ...args]);
      expect(scheduled.conditions.mode).toBe("reschedule");
      expect(scheduled.proposed.tasks[1].startDate).toBe("2027-03-03");
    }
  });

  it.each([
    ["--reschedule", "false"], ["--reschedule", "off"], ["--reschedule=false"],
    ["--reshedule"], ["--leveling=off", "--leveling", "on"], ["--leveling", "--reschedule"],
    ["--reschedule", "--reschedule"], ["--leveling="], ["--task", "a"], ["extra.json"],
  ].map(args => [args]))("refuses ambiguous plan arguments %j without a proposal", args => {
    const report = run("plan", [project(), project()], args, 1);
    expect(report).toMatchObject({ ok: false, error: expect.any(String) });
    expect(report).not.toHaveProperty("proposed");
  });

  it.each(["recalc", "validate", "explain"])("rejects --reschedule outside plan (%s)", command => {
    const args = command === "explain" ? ["--task", "a", "--reschedule"] : ["--reschedule"];
    expect(run(command, [project()], args, 1).error).toContain("--reschedule");
  });

  it.each(["off", "on"])("keeps actual starts and reports the sprint conflict after rescheduling with leveling %s", leveling => {
    const plan = buildProjectExport([
      { id: "a", name: "Build", order: 0, parentId: null, startDate: "2027-04-01", duration: 2, progress: 35, sprintIds: ["s"] },
      { id: "b", name: "Check", order: 1, parentId: null, startDate: "2027-04-01", duration: 1, predecessors: [{ id: "a", type: "FS", lag: 0 }] },
    ], [], [{ id: "s", name: "Future", order: 0, startDate: "2027-04-12", endDate: "2027-04-16" }]);
    const recalc = run("recalc", [plan], ["--leveling", leveling]);
    expect(recalc.tasks[0]).toMatchObject({ schedStart: "2027-04-01", schedFinish: "2027-04-02" });
    const report = run("plan", [plan, plan], ["--reschedule", "--leveling", leveling]);
    expect(report.proposed.tasks[0]).toEqual(plan.tasks[0]);
    expect(report.proposed.tasks[1].startDate).toBe("2027-04-05");
    expect(report.summary).toMatchObject({ startDateWritebacks: 1, rescheduleConverged: true });
    expect(report.sprintConflicts.after).toMatchObject([{ taskId: "a" }]);
  });

  it("forecasts without writeback and previews the selected effort with the existing plan command", () => {
    const original = buildProjectExport([
      { id: "build", name: "Build", parentId: null, order: 0, startDate: "2026-09-01", duration: 10, progress: 30 },
      { id: "test", name: "Test", parentId: null, order: 1, duration: 2, progress: 0, predecessors: [{ id: "build", type: "FS", lag: 0 }] },
      { id: "gate", name: "Gate", parentId: null, order: 2, duration: 0, progress: 0, milestone: true, milestoneMode: "fixed",
        fixedDate: "2026-09-18", startDate: "2026-09-18", predecessors: [{ id: "test", type: "FS", lag: 0 }] },
    ], [], [], [], false);
    const report = run("forecast", [original], ["--as-of", "2026-09-08"]);
    expect(report).toMatchObject({ ok: true, command: "forecast", asOf: "2026-09-08", blocked: false, leveling: false });
    expect(report.tasks.map(row => row.recommendedDays)).toEqual([20, null, null]);
    expect(report.tasks[0]).toMatchObject({ elapsedWorkdays: 6, forecastRemainingDays: 14, differenceDays: 10 });
    expect(report).not.toHaveProperty("proposed");

    const edited = structuredClone(original);
    edited.tasks[0].duration = report.tasks[0].recommendedDays;
    const plan = run("plan", [original, edited]);
    expect(plan.blocked).toBe(false);
    expect(plan.scheduleChanges.find(row => row.id === "test").schedFinish).toEqual({ from: "2026-09-16", to: "2026-10-05" });
    expect(plan.dependencyIssues.before).toEqual([]);
    expect(plan.dependencyIssues.after).toEqual([expect.objectContaining({
      code: "fixed-milestone-overrun", actualDate: "2026-09-18", requiredDate: "2026-10-06",
    })]);
    expect(plan.proposed.tasks).toEqual(edited.tasks);
    expect(plan.proposed.versions[0].rawTasks[0].duration).toBe(10);
  });

  it("uses calendar overrides and blocks integrity errors before recommending changes", () => {
    const data = buildProjectExport([
      { id: "task", name: "Task", order: 0, parentId: null, startDate: "2026-09-01", duration: 10, progress: 25 },
    ], [], [], [], false);
    data.calendarExceptions = [{ date: "2026-09-04", type: "holiday" }];
    const args = ["--as-of", "2026-09-08"];
    expect(run("forecast", [data], args).tasks[0]).toMatchObject({ elapsedWorkdays: 5, recommendedDays: 20 });
    data.tasks[0].predecessors = [{ id: "task", type: "FS", lag: 0 }];
    const blocked = run("forecast", [data], args);
    expect(blocked.blocked).toBe(true);
    expect(blocked).not.toHaveProperty("tasks");
  });

  it.each([[], ["--as-of"], ["--as-of", "2026-02-29"], ["--as-of", "2026-09-08", "--apply"]].map(args => [args]))(
    "refuses missing or invalid forecast arguments %j", args => {
      expect(run("forecast", [project()], args, 1)).toMatchObject({ ok: false });
    },
  );

  it.each([
    ["unchanged", 0, 0],
    ["empty", 2, 0],
    ["comparison", 0, 1],
    ["both", 1, 1],
  ])("reports history at risk on file replacement without changing the proposal (%s)", (kind, omitted, losingRestore) => {
    const original = project();
    const full = { ...buildVersionSnapshot(original, new Map(), "Full"), id: "v1" };
    const second = { ...full, id: "v2", name: "Second" };
    original.versions = [full, second];
    const comparison = {
      id: full.id, createdAt: full.createdAt, name: full.name, tasks: full.tasks, hasWbsInfo: true, hasFullSnapshot: false,
    };
    const versions = {
      unchanged: [second, { ...full, name: "New title" }],
      empty: [],
      comparison: [comparison, second],
      both: [comparison],
    }[kind];
    const edited = { ...original, versions };
    const report = run("plan", [original, edited]);
    expect(report.blocked).toBe(false);
    if (kind === "unchanged") expect(report.summary).not.toHaveProperty("versionHistoryLoss");
    else expect(report.summary.versionHistoryLoss).toEqual({ omitted, losingRestore, message: expect.stringContaining("元ファイル") });
    expect(report.proposed.versions[0].rawTasks).toEqual(original.tasks);
    expect(report.proposed.versions.slice(1)).toEqual(JSON.parse(JSON.stringify(versions)));
    expect(report.proposed).not.toHaveProperty("versionHistoryLoss");
  });

  it.each(["off", "on"])("recalc and explain show effective status and finite counts with leveling %s", leveling => {
    const data = project();
    data.tasks[0].occurrenceOverrides["2026-10-20"].skipped = true;
    const report = run("recalc", [data], ["--leveling", leveling]);
    expect(report.tasks[0]).toMatchObject({ progress: 50, recurrenceMetadata: { activeOccurrenceCount: 2, skippedOccurrenceCount: 1 } });
    expect(report.tasks[0].occurrences.map(({ progress, skipped }) => ({ progress, skipped }))).toEqual([
      { progress: 100, skipped: false }, { progress: 50, skipped: true }, { progress: 0, skipped: false },
    ]);
    const selected = run("explain", [data], ["--task", "series", "--occurrence", "2026-10-20", "--leveling", leveling]);
    expect(selected.task).toMatchObject({ occurrenceDate: "2026-10-20", progress: 50, skipped: true });
    expect(selected.schedule).toMatchObject({ schedStart: "2026-10-20", schedFinish: "2026-10-20", progress: 50, skipped: true });
    const series = run("explain", [data], ["--task", "series", "--leveling", leveling]);
    expect(series.task.progress).toBe(50); // Stored baseline remains separate from calculated status.
    expect(series.schedule).toMatchObject({ progress: 50, recurrenceMetadata: { activeOccurrenceCount: 2, skippedOccurrenceCount: 1 } });
    expect(series.schedule.occurrences[1]).toMatchObject({ progress: 50, skipped: true });
  });

  it.each([{ progress: 20 }, { skipped: true }])("plan reports a status-only occurrence edit %j without changing dates or raw extensions", patch => {
    const original = project();
    const edited = structuredClone(original);
    Object.assign(edited.tasks[0].occurrenceOverrides["2026-10-20"], patch);
    const report = run("plan", [original, edited], ["--reschedule"]);
    expect(report.blocked).toBe(false);
    expect(report.proposed.tasks).toEqual(edited.tasks);
    expect(report.proposed.tasks[0].progress).toBe(50);
    expect(report.proposed.versions[0].rawTasks).toEqual(original.tasks);
    expect(report.startDateChanges).toEqual([]);
    const change = report.scheduleChanges.find(change => change.id === "series");
    expect(change).toMatchObject({ kind: "changed" });
    expect(change).not.toHaveProperty("schedStart");
    expect(change).not.toHaveProperty("schedFinish");
    if (patch.progress !== undefined) expect(change.progress).toEqual({ from: 50, to: 40 });
    expect(change.occurrences.to[1]).toMatchObject(patch);
    expect(change.occurrences.from[1]).toMatchObject({ progress: 50, skipped: false });
    const savedOccurrence = report.proposed.versions[0].tasks[0].occurrences[1];
    expect(savedOccurrence).toMatchObject({ occurrenceDate: "2026-10-20", progress: 50, skipped: false });
  });

  it("reports zero aggregate progress and no active occurrences when every occurrence is skipped", () => {
    const data = project();
    for (const date of ["2026-10-13", "2026-10-20", "2026-10-27"]) data.tasks[0].occurrenceOverrides[date].skipped = true;
    const report = run("recalc", [data]);
    expect(report.tasks[0]).toMatchObject({ progress: 0, recurrenceMetadata: { activeOccurrenceCount: 0, skippedOccurrenceCount: 3 } });
    expect(report.tasks[0].occurrences.map(occurrence => occurrence.progress)).toEqual([100, 50, 0]);
    const explained = run("explain", [data], ["--task", "series"]);
    expect(explained.task.progress).toBe(50);
    expect(explained.schedule.progress).toBe(0);
  });
});
