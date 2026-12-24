/* =========================================================================================
   AIエージェントによるスケジュール調整用CLI
   ------------------------------------------------------------------------------------------
   Project Scheduler の保存JSON（schemaVersion: 1）を入力に、スケジュール計算・検証・変更影響の
   レポートを行う。このスクリプトは【JSONファイルを一切書き換えない】。保存はSkill手順に従って
   エージェントが行う（＝レポートをユーザーに提示し、保存可否の判断を仰いだうえで書き込む）。

   使い方:
     node cli.mjs validate <file> [--leveling on|off|auto]
     node cli.mjs recalc   <file> [--leveling on|off|auto]
     node cli.mjs forecast <file> --as-of YYYY-MM-DD
     node cli.mjs plan     <original.json> <edited.json> [--leveling on|off|auto]
     node cli.mjs explain  <file> --task <taskId> [--occurrence YYYY-MM-DD] [--leveling on|off|auto]

   出力は常に構造化JSON（stdout）。エージェントが日本語サマリーへ整形して提示する。
   ロジックの正は src/lib/。このファイルとバンドル成果物 cli.mjs には計算ロジックを書かない。
   ========================================================================================= */

import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  toISO, buildHolidayMap, makeCalendar,
  expandRecurringTasks, occurrenceId, isOccurrenceTask,
  runCPM, buildDisplaySchedule, deriveProjectStart,
  candidateFromDep, earliestSprintFloor, fixedMilestoneDate, computeAutoSchedule,
  idleSegments, forecastEffort, isISODate,
  detectSprintConflicts,
  detectDependencyIssues, SCHEDULE_DEPENDENCY_ISSUE_CODES,
  normalizeImportedProject, buildVersionSnapshot, previewVersionImport,
  checkFieldShapes, analyzeIntegrity, findParentCycles, validateProjectData, projectDependencyIssue,
  buildFlatList, isGroupId, effectivePredecessors,
  createAppTranslator, formatProjectIssue, formatLevelWarning,
  formatSprintConflictReason, formatSprintConflictSprintNames,
} from "./engine.js";

// src/lib/ はメッセージをコード＋パラメータで返すため、レポートの文言はアプリと同じメッセージカタログ
// （src/messages/ja.json）から作る。CLI のレポートは日本語のまま出す。
const tJa = createAppTranslator("ja");

function formatIssue(issue) {
  return { ...issue, message: formatProjectIssue(tJa, issue) };
}

/* -------------------------------------------------------------------------------------------
   入出力
   ------------------------------------------------------------------------------------------- */

function fail(message, extra = {}) {
  process.stdout.write(JSON.stringify({ ok: false, error: message, ...extra }, null, 2) + "\n");
  process.exit(1);
}

function emit(obj) {
  process.stdout.write(JSON.stringify({ ok: true, ...obj }, null, 2) + "\n");
}

function readProjectFile(path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    fail(`ファイルを読み込めません: ${path}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    fail(`JSONとして解釈できません: ${path}`, { detail: String(e && e.message || e) });
  }
  return parsed;
}

/** normalizeImportedProject を通し、失敗理由を日本語化して返す。 */
function normalizeOrFail(raw, path) {
  try {
    return normalizeImportedProject(raw);
  } catch (e) {
    if (e && e.message === "invalid_project_json") {
      fail(`保存フォーマットが正しくありません（schemaVersion:1 と必須項目を確認してください）: ${path}`, { issues: (e.issues || []).map(formatIssue) });
    }
    fail(`保存フォーマットを正規化できません: ${path}`, { detail: String(e && e.message || e) });
  }
}

/* -------------------------------------------------------------------------------------------
   引数パース（依存を持たない最小実装）
   ------------------------------------------------------------------------------------------- */

const commandOptions = new Map([
  ["validate", ["leveling"]],
  ["recalc", ["leveling"]],
  ["plan", ["leveling", "reschedule"]],
  ["forecast", ["as-of"]],
  ["explain", ["leveling", "task", "occurrence"]],
]);

function parseArgs(command, argv) {
  const positional = [];
  const opts = {};
  const allowed = commandOptions.get(command);
  if (!allowed) return { positional, opts }; // help and unknown commands are handled by main
  const rescheduleUsage = "--reschedule は値を取らないオプションです。開始日を維持する場合は指定しないでください。";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const equals = arg.indexOf("=");
    const key = arg.slice(2, equals < 0 ? undefined : equals);
    if (!allowed.includes(key)) fail(`${command} で使用できないオプションです（--${key}）`);
    if (Object.hasOwn(opts, key)) fail(`--${key} が重複しています。`);
    if (key === "reschedule") {
      if (equals >= 0) fail(rescheduleUsage);
      opts.reschedule = true;
      continue;
    }
    const value = equals >= 0 ? arg.slice(equals + 1) : argv[++i];
    if (!value || (equals < 0 && value.startsWith("--"))) fail(`--${key} の値を指定してください。`);
    opts[key] = value;
  }
  if (positional.length > (command === "plan" ? 2 : 1)) {
    fail(opts.reschedule ? rescheduleUsage : `${command} に余分な引数があります。`);
  }
  return { positional, opts };
}

function resolveLeveling(optValue, data) {
  const v = optValue === undefined ? "auto" : String(optValue).toLowerCase();
  if (v === "on") return true;
  if (v === "off") return false;
  if (v === "auto") return !!data.levelingOn;
  fail(`--leveling は on / off / auto のいずれかを指定してください（指定値: ${optValue}）`);
}

/* -------------------------------------------------------------------------------------------
   スケジュール計算（App.jsx の cpm / schedule useMemo と同じ手順）
   ------------------------------------------------------------------------------------------- */

function makeProjectCalendar(projectStart, calendarExceptions = []) {
  const y = Number(projectStart.slice(0, 4));
  return makeCalendar(buildHolidayMap(y - 1, y + 6), calendarExceptions);
}

/**
 * @param {object} data - 正規化済みプロジェクトデータ
 * @param {{respectManualPins?: boolean, leveling?: boolean}} opts
 */
export function computeSchedule(data, opts = {}) {
  const respectManualPins = opts.respectManualPins !== false;
  const leveling = !!opts.leveling;
  const tasks = data.tasks || [];
  const resources = data.resources || [];
  const sprints = data.sprints || [];
  const calendarExceptions = data.calendarExceptions || [];

  const projectStart = deriveProjectStart(tasks, toISO(new Date()));
  const cal = makeProjectCalendar(projectStart, calendarExceptions);
  const cpm = runCPM(tasks, cal, projectStart, sprints, { respectManualPins });

  // アプリの schedule useMemo と同じ組み立て（src/lib/scheduling.js の buildDisplaySchedule）。
  const display = buildDisplaySchedule(tasks, cpm.result, resources, cal, sprints, { leveling });
  const { schedule } = display;
  const levelWarnings = display.levelWarnings.map(w => formatLevelWarning(tJa, w));

  let projectEnd = cpm.projectEnd;
  schedule.forEach(v => { if (v.schedFinish && v.schedFinish > projectEnd) projectEnd = v.schedFinish; });

  const sprintConflicts = detectSprintConflicts(tasks, sprints, schedule).map(formatSprintConflict);
  // アプリのヘッダー「依存関係の矛盾」・WBS表・ガントチャートと同じ判定（src/lib/dependencyIssues.js）。
  const dependencyIssues = detectDependencyIssues(tasks, schedule, cal).map(issue => formatDependencyIssue(issue, tasks));

  return { projectStart, cal, cpm, schedule, projectEnd, leveling, levelWarnings, sprintConflicts, dependencyIssues };
}

/** buildFlatList 順（WBS表示順）でスケジュール行を整形する。 */
export function scheduleRows(data, schedule) {
  return buildFlatList(data.tasks, new Set()).map(t => {
    const s = schedule.get(t.id) || {};
    return {
      id: t.id,
      wbsNo: t.wbsNo,
      name: t.name,
      level: t.level,
      isGroup: t.hasChildren,
      assigneeId: t.assigneeId || null,
      milestone: !!t.milestone,
      milestoneMode: t.milestone ? (t.milestoneMode || "flexible") : undefined,
      duration: typeof t.duration === "number" ? t.duration : undefined,
      progress: typeof s.progress === "number" ? s.progress : (t.progress || 0),
      schedStart: s.schedStart ?? null,
      schedFinish: s.schedFinish ?? null,
      critical: !!s.critical,
      float: typeof s.float === "number" ? s.float : null,
      governed: !!s.governed,
      ...(s.occurrences ? {
        occurrences: s.occurrences.map(occurrence => ({
          id: occurrence.id, occurrenceDate: occurrence.occurrenceDate,
          schedStart: occurrence.schedStart, schedFinish: occurrence.schedFinish,
          progress: typeof occurrence.progress === "number" ? occurrence.progress : (t.progress || 0), skipped: occurrence.skipped === true,
        })),
        recurrenceMetadata: s.recurrenceMetadata,
      } : {}),
    };
  });
}

/* -------------------------------------------------------------------------------------------
   検証（スキーマ ＋ 参照整合性 ＋ 循環依存）
   ------------------------------------------------------------------------------------------- */

/** Keep dependency diagnostics in the shared severity/code/path format. */
function formatDependencyIssue(issue, tasks) {
  return formatIssue(projectDependencyIssue(issue, tasks));
}

/** src/lib/sprints.js の判定結果（理由はコード＋パラメータ）を、レポート用の文言（sprintName・reasons）へ整形する。 */
function formatSprintConflict(conflict) {
  const { taskId, name, wbsNo, reasons } = conflict;
  return {
    taskId, name, wbsNo,
    sprintName: formatSprintConflictSprintNames(tJa, conflict),
    reasons: reasons.map(r => formatSprintConflictReason(tJa, r)),
  };
}

export { checkFieldShapes, analyzeIntegrity, findParentCycles };

/* -------------------------------------------------------------------------------------------
   バージョンスナップショット（App.jsx saveVersion と同一構造）
   ------------------------------------------------------------------------------------------- */

export { buildVersionSnapshot };

/** 「自動スケジューリング実行」（App.jsx runScheduling）と同じ書き戻し。
 *  グループとサマリー以外の全リーフの startDate に、respectManualPins:false の CPM 結果の
 *  schedStart を書き戻す。schedStart は runCPM の選択ロジックにより、固定マイルストーン自身は
 *  LS/LF（＝fixedDate 由来）、それ以外は ES/EF（最短）となる（CLAUDE.md 準拠）。
 *  opts.leveling が true のときは、平準化後の配置日（＝平準化ON時の表示スケジュールと一致する
 *  日付）を書き戻す（autoScheduleStartDates 参照）。App のボタンと結果を揃えるため、
 *  固定マイルストーンを特別扱いしない（＝アプリと CLI で結果がずれないようにする）。 */
export function applyAutoSchedule(data, projectStart, cal, opts = {}) {
  const { startDates, converged } = computeAutoSchedule(
    data.tasks, cal, projectStart, data.sprints || [], data.resources || [],
    { leveling: !!opts.leveling }
  );
  const changed = [];
  const tasks = data.tasks.map(t => {
    if (t.recurrence || isGroupId(data.tasks, t.id) || !startDates.has(t.id)) return t;
    const to = startDates.get(t.id);
    if (t.startDate !== to) changed.push({ id: t.id, from: t.startDate ?? null, to });
    return { ...t, startDate: to };
  });
  // converged: 平準化ONで、書き戻した開始日と表示（平準化後の配置日）の一致を確認できたか
  return { tasks, changed, converged };
}

/* -------------------------------------------------------------------------------------------
   コマンド
   ------------------------------------------------------------------------------------------- */

/** computeSchedule を安全に呼ぶ。整合性検査をすり抜けた不正値でも例外を投げず、
 *  呼び出し側で扱えるようにする（スタックトレースではなく整形済みエラーを返す）。 */
function tryComputeSchedule(data, opts) {
  try {
    return { ok: true, result: computeSchedule(data, opts) };
  } catch (e) {
    return { ok: false, error: `スケジュール計算に失敗しました: ${String((e && e.message) || e)}` };
  }
}

/** ID重複・親子関係の循環など、スケジュールを計算しても意味のある結果にならない整合性エラー（型エラーは別途判定）。 */
const SCHEDULE_BLOCKING_CODES = new Set(["duplicate-task-id", "parent-cycle"]);

/**
 * validate の本体（ファイル入出力を除いた純粋な処理）。参照整合性（analyzeIntegrity）に加え、表示スケジュールを
 * 計算して開始日との矛盾・固定マイルストーンの期日超過（アプリと同じ判定）を issues に追加する。
 * 型エラー・ID重複・親子関係の循環がある場合はスケジュールを使う判定を行わない（scheduleChecks.performed=false）。
 * @param {object} data - 正規化済みプロジェクトデータ
 * @param {{leveling?: boolean}} [opts] - 表示スケジュールの平準化条件（既定はデータの levelingOn）
 */
export function validateProject(data, opts = {}) {
  const leveling = opts.leveling === undefined ? !!data?.levelingOn : !!opts.leveling;
  const issues = data && Object.hasOwn(data, "schemaVersion") ? validateProjectData(data) : analyzeIntegrity(data);
  let scheduleChecks;
  const blocking = checkFieldShapes(data).find(i => i.severity === "error")
    || issues.find(i => i.severity === "error" && SCHEDULE_BLOCKING_CODES.has(i.code));
  if (blocking) {
    scheduleChecks = { performed: false, leveling, reason: `整合性エラー（${blocking.code}）があるため、日程に関する依存関係の検査を行いませんでした` };
  } else {
    const computed = tryComputeSchedule(data, { respectManualPins: true, leveling });
    if (computed.ok) {
      const scheduleCodes = new Set(SCHEDULE_DEPENDENCY_ISSUE_CODES);
      issues.push(...computed.result.dependencyIssues.filter(i => scheduleCodes.has(i.code)));
      scheduleChecks = { performed: true, leveling };
    } else {
      scheduleChecks = { performed: false, leveling, reason: computed.error };
    }
  }
  return { valid: !issues.some(i => i.severity === "error"), issues: issues.map(formatIssue), scheduleChecks };
}

function cmdValidate(positional, opts) {
  const [path] = positional;
  if (!path) fail("使い方: validate <file> [--leveling on|off|auto]");
  const raw = readProjectFile(path);

  let data;
  try {
    data = normalizeImportedProject(raw);
  } catch (e) {
    const schemaError = e && e.message === "invalid_project_json";
    return emit({
      command: "validate",
      file: path,
      valid: false,
      schemaValid: false,
      issues: e?.issues?.map(formatIssue) || [{
        severity: "error",
        path: "$",
        code: schemaError ? "schema" : "normalize",
        message: schemaError
          ? "保存フォーマットが正しくありません（schemaVersion:1 と必須トップレベル項目 tasks/resources/sprints/versions/exportedAt を確認してください）"
          : String(e && e.message || e),
      }],
    });
  }

  const leveling = resolveLeveling(opts.leveling, data);
  const { valid, issues, scheduleChecks } = validateProject(data, { leveling });
  emit({
    command: "validate",
    file: path,
    valid,
    schemaValid: true,
    scheduleChecks,
    counts: {
      tasks: data.tasks.length,
      resources: data.resources.length,
      sprints: data.sprints.length,
      versions: data.versions.length,
    },
    issues,
  });
}

function cmdForecast(positional, opts) {
  const [path] = positional;
  const asOf = opts["as-of"];
  if (positional.length !== 1 || !isISODate(asOf) || Object.keys(opts).some(key => key !== "as-of")) {
    fail("使い方: forecast <file> --as-of YYYY-MM-DD（進捗率を記録した実在の日付を指定してください）");
  }
  const data = normalizeOrFail(readProjectFile(path), path);
  const integrity = analyzeIntegrity(data).map(formatIssue);
  if (integrity.some(issue => issue.severity === "error")) {
    return emit({ command: "forecast", file: path, asOf, blocked: true, integrityIssues: integrity });
  }
  const cal = makeProjectCalendar(deriveProjectStart(data.tasks, asOf), data.calendarExceptions);
  emit({
    command: "forecast", file: path, asOf, blocked: false,
    assumptions: [
      "保存した開始日から基準日末まで、稼働日ごとに1人日を費やし、進捗速度が一定と仮定します。",
      "平準化が有効な担当者付きタスクは実稼働を要確認とし、延長を提案しません。",
      "推奨値は総工数の候補です。plan で影響を確認し、利用者の承認後にだけ反映してください。",
    ],
    leveling: data.levelingOn, integrityIssues: integrity,
    tasks: forecastEffort(data.tasks, asOf, cal, { leveling: data.levelingOn }),
  });
}

function cmdRecalc(positional, opts) {
  const [path] = positional;
  if (!path) fail("使い方: recalc <file> [--leveling on|off|auto]");
  const data = normalizeOrFail(readProjectFile(path), path);

  const integrity = analyzeIntegrity(data).map(formatIssue);
  const leveling = resolveLeveling(opts.leveling, data);
  const computed = tryComputeSchedule(data, { respectManualPins: true, leveling });
  if (!computed.ok) {
    return emit({ command: "recalc", file: path, computeFailed: true, error: computed.error, integrityIssues: integrity });
  }
  const r = computed.result;

  emit({
    command: "recalc",
    file: path,
    conditions: {
      leveling,
      levelingSource: opts.leveling === undefined || String(opts.leveling).toLowerCase() === "auto" ? "json" : "override",
      projectStart: r.projectStart,
      respectManualPins: true,
    },
    projectEnd: r.projectEnd,
    tasks: scheduleRows(data, r.schedule),
    sprintConflicts: r.sprintConflicts,
    levelWarnings: r.levelWarnings,
    dependencyIssues: r.dependencyIssues,
    integrityIssues: integrity,
  });
}

function cmdPlan(positional, opts) {
  const [originalPath, editedPath] = positional;
  if (!originalPath || !editedPath) {
    fail("使い方: plan <original.json> <edited.json> [--reschedule] [--leveling on|off|auto]");
  }

  const original = normalizeOrFail(readProjectFile(originalPath), originalPath);
  const edited = normalizeOrFail(readProjectFile(editedPath), editedPath);

  // 編集後データの整合性を先に確認。error があれば提案JSONは出さない。
  const integrity = analyzeIntegrity(edited).map(formatIssue);
  if (integrity.some(i => i.severity === "error")) {
    return emit({
      command: "plan",
      original: originalPath,
      edited: editedPath,
      blocked: true,
      reason: "編集後データに整合性エラーがあります。修正してから再実行してください。",
      integrityIssues: integrity,
    });
  }

  // --reschedule: 「自動スケジューリング実行」相当で全リーフの startDate を依存関係ベースの
  // 日程へ書き戻す（平準化OFFなら CPM 最短、ON なら平準化後の配置日。autoScheduleStartDates 参照）。
  // 既定（なし）: ユーザーの編集内容だけを反映し、既存の startDate ピンはそのまま残す。
  const reschedule = !!opts.reschedule;
  const beforeLeveling = !!original.levelingOn;
  const afterLeveling = resolveLeveling(opts.leveling, edited);

  // before: 元データを「現在アプリで見えている」条件で計算（差分とスナップショットの基準）
  const beforeComputed = tryComputeSchedule(original, { respectManualPins: true, leveling: beforeLeveling });
  if (!beforeComputed.ok) {
    return emit({ command: "plan", original: originalPath, edited: editedPath, blocked: true, reason: beforeComputed.error, integrityIssues: analyzeIntegrity(original).map(formatIssue) });
  }
  const before = beforeComputed.result;

  let proposedTasks = edited.tasks;
  let startDateChanges = [];
  let rescheduleConverged = null;
  if (reschedule) {
    const editedProjectStart = deriveProjectStart(edited.tasks, toISO(new Date()));
    const editedCal = makeProjectCalendar(editedProjectStart, edited.calendarExceptions || []);
    const applied = applyAutoSchedule(edited, editedProjectStart, editedCal, { leveling: afterLeveling });
    proposedTasks = applied.tasks;
    startDateChanges = applied.changed;
    rescheduleConverged = applied.converged;
  }

  // A browser import retains local-only versions. Replacing a file with
  // proposed does not. Report that difference without reattaching omitted history.
  const { kept: omitted, losingRestore } = previewVersionImport(original.versions, edited.versions);
  const versionHistoryLoss = omitted || losingRestore ? {
    omitted,
    losingRestore,
    message: [
      "提案JSONで元ファイルを置き換えると、過去の履歴に影響があります。",
      omitted ? `元の履歴のうち${omitted}件は提案に含まれません。` : "",
      losingRestore ? `復元できた履歴のうち${losingRestore}件は比較専用になります。` : "",
      "履歴を残すには、元ファイルを別に保管してください。",
    ].join(""),
  } : null;

  // 提案JSON: versions 先頭に「調整前」スナップショットを追加
  const snapshotName = `AI調整前 ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const proposed = {
    ...edited,
    tasks: proposedTasks,
    levelingOn: afterLeveling,
    versions: [buildVersionSnapshot(original, before.schedule, snapshotName), ...edited.versions],
    exportedAt: new Date().toISOString(),
  };

  // after: 提案JSONを表示条件で計算（保存後にアプリで見えるスケジュール）
  const afterComputed = tryComputeSchedule(proposed, { respectManualPins: true, leveling: afterLeveling });
  if (!afterComputed.ok) {
    return emit({ command: "plan", original: originalPath, edited: editedPath, blocked: true, reason: afterComputed.error, integrityIssues: integrity });
  }
  const after = afterComputed.result;
  const leveling = afterLeveling;

  const beforeRows = scheduleRows(original, before.schedule);
  const afterRows = scheduleRows(proposed, after.schedule);
  const beforeById = new Map(beforeRows.map(r => [r.id, r]));
  const afterIds = new Set(afterRows.map(r => r.id));

  const scheduleChanges = [];
  for (const a of afterRows) {
    const b = beforeById.get(a.id);
    if (!b) {
      scheduleChanges.push({ id: a.id, wbsNo: a.wbsNo, name: a.name, kind: "added", schedStart: a.schedStart, schedFinish: a.schedFinish, critical: a.critical });
      continue;
    }
    const startChanged = b.schedStart !== a.schedStart;
    const finishChanged = b.schedFinish !== a.schedFinish;
    const critChanged = b.critical !== a.critical;
    const progressChanged = b.progress !== a.progress;
    const occurrencesChanged = JSON.stringify(b.occurrences) !== JSON.stringify(a.occurrences);
    if (!startChanged && !finishChanged && !critChanged && !progressChanged && !occurrencesChanged) continue;
    let shiftWorkdays;
    if (startChanged && b.schedStart && a.schedStart) {
      shiftWorkdays = after.cal.workdaysBetween(b.schedStart, a.schedStart);
    }
    scheduleChanges.push({
      id: a.id, wbsNo: a.wbsNo, name: a.name, kind: "changed",
      ...(startChanged ? { schedStart: { from: b.schedStart, to: a.schedStart } } : {}),
      ...(finishChanged ? { schedFinish: { from: b.schedFinish, to: a.schedFinish } } : {}),
      ...(critChanged ? { critical: { from: b.critical, to: a.critical } } : {}),
      ...(progressChanged ? { progress: { from: b.progress, to: a.progress } } : {}),
      ...(occurrencesChanged ? { occurrences: { from: b.occurrences || [], to: a.occurrences || [] } } : {}),
      ...(shiftWorkdays !== undefined ? { shiftWorkdays } : {}),
    });
  }
  for (const b of beforeRows) {
    if (!afterIds.has(b.id)) scheduleChanges.push({ id: b.id, wbsNo: b.wbsNo, name: b.name, kind: "removed" });
  }

  const newlyCritical = scheduleChanges.filter(c => c.critical && c.critical.from === false && c.critical.to === true).map(c => ({ id: c.id, wbsNo: c.wbsNo, name: c.name }));
  const noLongerCritical = scheduleChanges.filter(c => c.critical && c.critical.from === true && c.critical.to === false).map(c => ({ id: c.id, wbsNo: c.wbsNo, name: c.name }));

  emit({
    command: "plan",
    original: originalPath,
    edited: editedPath,
    blocked: false,
    conditions: {
      mode: reschedule ? "reschedule" : "adjust",
      leveling,
      levelingSource: opts.leveling === undefined || String(opts.leveling).toLowerCase() === "auto" ? "json" : "override",
      levelingChanged: beforeLeveling !== afterLeveling,
      projectStart: after.projectStart,
    },
    summary: {
      projectEnd: { from: before.projectEnd, to: after.projectEnd },
      tasksWithChangedSchedule: scheduleChanges.filter(c => c.kind === "changed").length,
      startDateWritebacks: startDateChanges.length,
      // --reschedule 時のみ。false なら書き戻した開始日と表示（平準化後の配置日）の一致を確認できていない
      rescheduleConverged,
      newlyCritical,
      noLongerCritical,
      snapshotName,
      ...(versionHistoryLoss ? { versionHistoryLoss } : {}),
    },
    startDateChanges,
    scheduleChanges,
    sprintConflicts: { before: before.sprintConflicts, after: after.sprintConflicts },
    levelWarnings: { before: before.levelWarnings, after: after.levelWarnings },
    dependencyIssues: { before: before.dependencyIssues, after: after.dependencyIssues },
    integrityIssues: integrity,
    proposed,
  });
}

function cmdExplain(positional, opts) {
  const [path] = positional;
  const taskId = opts.task;
  if (!path || !taskId) fail("使い方: explain <file> --task <taskId> [--occurrence YYYY-MM-DD] [--leveling on|off|auto]");
  const data = normalizeOrFail(readProjectFile(path), path);
  const storedTask = data.tasks.find(t => t.id === taskId);
  if (!storedTask) fail(`タスクが見つかりません: ${taskId}`);
  const expandedTasks = expandRecurringTasks(data.tasks);
  const selectedId = opts.occurrence ? occurrenceId(taskId, opts.occurrence) : taskId;
  const task = expandedTasks.find(t => t.id === selectedId);
  if (!task) fail(`対象期間内の回が見つかりません: ${taskId} @ ${opts.occurrence}`);

  const leveling = resolveLeveling(opts.leveling, data);
  const computed = tryComputeSchedule(data, { respectManualPins: true, leveling });
  if (!computed.ok) {
    return emit({ command: "explain", file: path, computeFailed: true, error: computed.error, integrityIssues: analyzeIntegrity(data).map(formatIssue) });
  }
  const r = computed.result;
  const s = r.schedule.get(selectedId) || {};

  const byId = {};
  expandedTasks.forEach(t => (byId[t.id] = t));
  const nameOf = id => {
    const value = byId[id];
    const name = value?.name || id;
    return isOccurrenceTask(value) ? `${name} [${value.occurrenceDate}]` : name;
  };
  const sprintById = {};
  (data.sprints || []).forEach(sp => (sprintById[sp.id] = sp));

  let predecessors = [];
  const hasChildren = isGroupId(expandedTasks, selectedId);
  const fixedDate = fixedMilestoneDate(task);
  if (!hasChildren) {
    predecessors = effectivePredecessors(byId, task).map(dep => {
      const ps = r.schedule.get(dep.id) || {};
      let candidate = null, requiredDate = null;
      const side = dep.type === "FF" || dep.type === "SF" ? "finish" : "start";
      if (ps.schedStart && ps.schedFinish) {
        const dates = { start: ps.schedStart, finish: ps.schedFinish };
        // Finish constraints keep their actual endpoint, including fixed weekends.
        // Use the same fixed-date exception for FF/SF as the scheduler.
        requiredDate = side === "finish"
          ? r.cal.shift(dep.type === "FF" ? dates.finish : dates.start, dep.lag)
          : candidateFromDep(r.cal, dep, dates, 0).start;
        candidate = isOccurrenceTask(task) && side === "finish"
          ? null : candidateFromDep(r.cal, dep, dates, task.duration || 0, fixedDate).start;
      }
      return {
        id: dep.occurrenceSeriesId || dep.id,
        ...(dep.occurrenceDate ? { occurrenceDate: dep.occurrenceDate } : {}),
        name: nameOf(dep.id),
        requiredSide: side, requiredDate,
        type: dep.type,
        lag: dep.lag,
        predFinish: ps.schedFinish ?? null,
        impliedStart: candidate,
      };
    });
  }
  const bindingPred = predecessors.reduce((best, p) => {
    if (!p.impliedStart) return best;
    if (!best || p.impliedStart > best.impliedStart) return p;
    return best;
  }, null);

  // A WBS parent retains its original leaf fields for Outdent. They do not
  // constrain the child rollup. Recurring series keep their fixed-date rules.
  const isWbsParent = hasChildren && !storedTask.recurrence;
  const sprintFloor = isWbsParent ? null : earliestSprintFloor(task.sprintIds, sprintById, r.cal);
  // Progress can preserve a recorded start, but cannot pin an empty date.
  const isPinned = !isWbsParent && !!task.startDate;
  // スプリントフロアが「効いた」＝ピン留めされておらず、依存関係が示す開始日よりフロアが後で、
  // かつ最終的な schedStart がフロアと一致している場合のみ true（依存とフロアがたまたま同日の誤検出を避ける）。
  const sprintFloorApplied = !!(
    !fixedDate && sprintFloor && s.schedStart && sprintFloor === s.schedStart && !isPinned
    && (!bindingPred || !bindingPred.impliedStart || sprintFloor > bindingPred.impliedStart)
  );

  emit({
    command: "explain",
    file: path,
    task: {
      id: taskId,
      ...(isOccurrenceTask(task) ? { occurrenceDate: task.occurrenceDate, skipped: task.skipped === true } : {}),
      ...(storedTask.recurrence ? { recurrence: storedTask.recurrence } : {}),
      name: task.name,
      duration: task.duration ?? null,
      startDate: task.startDate ?? null,
      progress: task.progress || 0,
      milestone: !!task.milestone,
      milestoneMode: task.milestone ? (task.milestoneMode || "flexible") : null,
      fixedDate: task.fixedDate ?? null,
      sprintIds: task.sprintIds || [],
    },
    conditions: { leveling, projectStart: r.projectStart },
    schedule: {
      ES: s.ES ?? null, EF: s.EF ?? null, LS: s.LS ?? null, LF: s.LF ?? null,
      schedStart: s.schedStart ?? null, schedFinish: s.schedFinish ?? null,
      float: typeof s.float === "number" ? s.float : null,
      progress: typeof s.progress === "number" ? s.progress : (task.progress || 0),
      ...(isOccurrenceTask(task) ? { skipped: task.skipped === true } : {}),
      critical: !!s.critical,
      governed: !!s.governed,
      ...(s.occurrences ? { occurrences: s.occurrences.map(o => ({ occurrenceDate: o.occurrenceDate, schedStart: o.schedStart, schedFinish: o.schedFinish, progress: typeof o.progress === "number" ? o.progress : (storedTask.progress || 0), skipped: o.skipped === true })), recurrenceMetadata: s.recurrenceMetadata } : {}),
    },
    drivers: {
      pinned: isPinned,
      pinnedReason: !isPinned ? null : storedTask.recurrence ? "繰り返しの各回は固定暦日（自動スケジューリングでも移動しない）" : (task.progress || 0) > 0
        ? "進捗率が入力済み（着手済み）のため開始日に固定"
        : "開始日が手入力されているため通常表示では固定（自動スケジューリング実行では無視）",
      bindingPredecessor: bindingPred ? { id: bindingPred.id, ...(bindingPred.occurrenceDate ? { occurrenceDate: bindingPred.occurrenceDate } : {}), name: bindingPred.name, impliedStart: bindingPred.impliedStart } : null,
      sprintFloor,
      sprintFloorApplied,
      fixedMilestoneBackward: !!(!isWbsParent && task.milestone && task.milestoneMode === "fixed"),
    },
    predecessors,
    // 日別割当（平準化ONでは担当者の稼働上限に合わせて延長した割当、OFFでは開始日からの連続配分）。
    // idleSegments は期間内で稼働上限により割当がなかった稼働日の区間と理由（daily=他タスクで埋まっている）。
    allocation: s.allocation ? {
      allocatedDays: s.allocation.alloc.length,
      days: s.allocation.alloc,
      idleSegments: idleSegments(s.allocation.idle, s.allocation.alloc).map(seg => ({
        ...seg,
        taskNames: seg.taskIds.map(id => nameOf(id)),
      })),
      overCapacity: !!s.allocation.overCapacity,
    } : null,
    dependencyIssues: r.dependencyIssues.filter(i => i.ids.includes(taskId)),
  });
}

/* -------------------------------------------------------------------------------------------
   エントリ
   ------------------------------------------------------------------------------------------- */

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, opts } = parseArgs(command, rest);

  switch (command) {
    case "validate": return cmdValidate(positional, opts);
    case "recalc": return cmdRecalc(positional, opts);
    case "forecast": return cmdForecast(positional, opts);
    case "plan": return cmdPlan(positional, opts);
    case "explain": return cmdExplain(positional, opts);
    case undefined:
    case "--help":
    case "help":
      process.stdout.write([
        "Project Scheduler — スケジュール調整CLI",
        "",
        "  validate <file> [--leveling on|off|auto]",
        "  recalc   <file> [--leveling on|off|auto]",
        "  forecast <file> --as-of YYYY-MM-DD",
        "  plan     <original.json> <edited.json> [--reschedule] [--leveling on|off|auto]",
        "  explain  <file> --task <taskId> [--occurrence YYYY-MM-DD] [--leveling on|off|auto]",
        "",
        "--reschedule は値なしで指定します。開始日を維持する場合は指定を省略します。",
        "--leveling off と --leveling=off は同じ指定です。",
        "出力は構造化JSON。このCLIはJSONファイルを書き換えません。",
        "",
      ].join("\n"));
      process.exit(command === undefined ? 1 : 0);
      break;
    default:
      fail(`不明なコマンド: ${command}`);
  }
}

// 直接実行された場合のみ main() を走らせる（テストから import しても副作用が出ないようにする）。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
