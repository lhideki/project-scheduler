import { formatDeps, parseDepInput } from "./deps.js";
import { effortHundredths } from "./effortPrecision.js";
import { catalogValues, createAppTranslator, DEFAULT_LOCALE } from "./i18n.js";

export const WBS_EDITABLE_COLUMNS = [
  "name", "startDate", "duration", "assignee", "sprint", "progress", "predecessors",
];

function validISODate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toISOString().slice(0, 10) === value;
}

function emptyMark(value) {
  return value === "" || value === "—" || value === "-";
}

// 貼り付けでは、表示中の言語に関わらずどちらの言語の表記（例: 「固定」/Fixed、「完了」/Done）も受け付ける。
// 表記はメッセージカタログから集める（カタログと二重管理しない）。比較は小文字化して行う。
const lowerValues = key => catalogValues(key).map(v => v.toLowerCase());
const FIXED_TOKENS = [...lowerValues("wbs.milestoneMode.fixed"), "fixed"];
const FLEXIBLE_TOKENS = [...lowerValues("wbs.milestoneMode.flexible"), "flexible"];
const DONE_TOKENS = [...lowerValues("common.done"), "済", "true", "yes"];
const NOT_DONE_TOKENS = [...lowerValues("common.notDone"), "false", "no"];

let defaultTranslator = null;
function translatorOf(context) {
  if (context.t) return context.t;
  if (!defaultTranslator) defaultTranslator = createAppTranslator(DEFAULT_LOCALE);
  return defaultTranslator;
}

/**
 * タスクの1セルをテキスト化する（コピー用）。マイルストーンの固定/柔軟など、言語に依存する表記は
 * context.t（表示中の言語の翻訳関数。省略時は日本語）でメッセージカタログから作る。
 */
export function taskCellText(task, column, context) {
  const { resources = [], sprints = [], idToNo = {}, schedule } = context;
  switch (column) {
    case "name": return task.name || "";
    case "startDate": {
      if (!task.milestone) return task.startDate || "";
      if (task.milestoneMode === "fixed") return task.fixedDate || "";
      return schedule?.get(task.id)?.schedStart || task.startDate || "";
    }
    case "duration": return task.milestone ? "" : String(task.duration ?? "");
    case "assignee": {
      if (task.milestone) return translatorOf(context)(task.milestoneMode === "fixed" ? "wbs.milestoneMode.fixed" : "wbs.milestoneMode.flexible");
      return resources.find(r => r.id === task.assigneeId)?.name || "";
    }
    case "sprint": return sprints.filter(sp => (task.sprintIds || []).includes(sp.id)).map(sp => sp.name).join(", ");
    case "progress": {
      const result = schedule?.get(task.id);
      if (task.recurrence && result) return result.recurrenceMetadata?.activeOccurrenceCount === 0 ? "—" : String(result.progress || 0);
      return String(task.progress || 0);
    }
    case "predecessors": return formatDeps(task.predecessors, idToNo);
    default: return "";
  }
}

/** 表示番号や重複し得る名前とは別に、アプリ内でコピーした時点の参照を保持する。 */
export function taskCellReference(task, column) {
  if (column === "predecessors") return { predecessors: (task.predecessors || []).map(dep => ({ ...dep })) };
  if (column === "assignee" && !task.milestone) return { assigneeId: task.assigneeId || null };
  if (column === "sprint") return { sprintIds: [...(task.sprintIds || [])] };
  return null;
}

// 行の内部形式も外部のクリップボードに渡るため、タスク全体は複製しない。
// 備考や繰り返しの個別設定など、行貼り付けに使わない情報は含めない。
export function taskRowSnapshot(task, context) {
  const row = {
    name: task.name || "",
    predecessors: (task.predecessors || []).map(({ id, type, lag, occurrenceDate }) =>
      ({ id, type, lag, ...(occurrenceDate ? { occurrenceDate } : {}) })),
  };
  if (context.hasChildren) return row;
  row.startDate = taskCellText(task, "startDate", context);
  row.progress = Number(taskCellText(task, "progress", context)) || 0;
  row.sprintIds = [...(task.sprintIds || [])];
  if (task.milestone) {
    row.milestone = true;
    row.milestoneMode = task.milestoneMode || "flexible";
    if (row.milestoneMode === "fixed") row.fixedDate = row.startDate;
  } else {
    row.duration = task.duration;
    row.assigneeId = task.assigneeId || null;
  }
  return row;
}

// 対象の行で実際に更新する列だけを照合する。特定回の識別には元の日付を使う。
export function copiedReferencesAvailable(task, patch, { idToNo, resources, sprints, schedule }) {
  if (patch.predecessors?.some(dep => dep.id === task.id || !Object.hasOwn(idToNo, dep.id) ||
    (dep.occurrenceDate && !schedule?.get(dep.id)?.occurrences?.some(o => o.occurrenceDate === dep.occurrenceDate)))) return false;
  if (patch.sprintIds?.some(id => !sprints.some(sp => sp.id === id))) return false;
  return !patch.assigneeId || resources.some(r => r.id === patch.assigneeId);
}

/** 同じ列への貼り付け専用。参照が1つでも失われた場合はセル全体を変更しない。 */
export function copiedReferencePatch(task, reference, context) {
  if (!copiedReferencesAvailable(task, reference, context)) return null;
  if (reference.predecessors) return { predecessors: reference.predecessors.map(dep => ({ ...dep })) };
  if (context.hasChildren) return null;
  if (reference.sprintIds) return { sprintIds: [...reference.sprintIds] };
  if (task.milestone) return null;
  return { assigneeId: reference.assigneeId };
}

// 外部テキストにはコピー元の参照がない。名前の重複や別項目の ID と
// 名前の一致を配列順で解決すると、担当やスプリントの開始日が変わってしまう。
function referenceMatches(items, token) {
  return items.filter(item => item.id === token || item.name === token);
}

const sprintTokens = text => text.split(/[,、;]/).map(token => token.trim()).filter(Boolean);

// 「A, B」が一つの名前や ID でもある場合、「C, A, B」の一部でも勝手に分割しない。
// 前後にも区切りを置き、「AA, B」のような部分一致を除く。
function includesCompoundSprint(tokens, sprints) {
  const list = "," + tokens.join(",") + ",";
  return sprints.some(sprint => [sprint.id, sprint.name].some(value => {
    if (!/[,、;]/.test(value)) return false;
    const parts = sprintTokens(value);
    return parts.length > 1 && list.includes("," + parts.join(",") + ",");
  }));
}

/** クリップボード上の1セルを、対象タスクに適用できるpatchへ変換する。 */
export function taskCellPatch(task, column, rawText, context) {
  const { resources = [], sprints = [], noToId = {}, hasChildren = false } = context;
  const text = String(rawText ?? "").trim();
  switch (column) {
    case "name":
      return { ok: true, patch: { name: text } };
    case "startDate":
      if (task.recurrence) return { ok: false, patch: {}, error: "protected-recurrence" };
      if (hasChildren || (!emptyMark(text) && !validISODate(text))) return { ok: false, patch: {} };
      return task.milestone
        ? { ok: true, patch: { fixedDate: emptyMark(text) ? "" : text, startDate: emptyMark(text) ? "" : text } }
        : { ok: true, patch: { startDate: emptyMark(text) ? "" : text } };
    case "duration": {
      if (hasChildren || task.milestone) return { ok: false, patch: {} };
      const value = Number(text);
      if (emptyMark(text) || !Number.isFinite(value) || value < 0) return { ok: false, patch: {} };
      return { ok: true, patch: { duration: effortHundredths(value) / 100 } };
    }
    case "assignee": {
      if (hasChildren) return { ok: false, patch: {} };
      if (task.milestone) {
        const normalized = text.toLowerCase();
        if (FIXED_TOKENS.includes(normalized)) return { ok: true, patch: { milestoneMode: "fixed" } };
        if (FLEXIBLE_TOKENS.includes(normalized) || emptyMark(text)) return { ok: true, patch: { milestoneMode: "flexible" } };
        return { ok: false, patch: {} };
      }
      if (emptyMark(text)) return { ok: true, patch: { assigneeId: null } };
      const matches = referenceMatches(resources, text);
      if (matches.length > 1) return { ok: false, patch: {}, error: "ambiguous-reference" };
      const [resource] = matches;
      return resource ? { ok: true, patch: { assigneeId: resource.id } } : { ok: false, patch: {} };
    }
    case "sprint": {
      if (hasChildren) return { ok: false, patch: {} };
      if (emptyMark(text)) return { ok: true, patch: { sprintIds: [] } };
      const tokens = sprintTokens(text);
      if (!tokens.length) return { ok: false, patch: {} };
      const matches = tokens.map(token => referenceMatches(sprints, token));
      if (matches.some(items => items.length > 1)) return { ok: false, patch: {}, error: "ambiguous-reference" };
      const resolved = matches.map(items => items[0]?.id);
      if (resolved.some(id => !id)) return { ok: false, patch: {} };
      if (tokens.length > 1 && includesCompoundSprint(tokens, sprints)) {
        return { ok: false, patch: {}, error: "ambiguous-reference" };
      }
      return { ok: true, patch: { sprintIds: [...new Set(resolved)] } };
    }
    case "progress": {
      if (task.recurrence) return { ok: false, patch: {}, error: "protected-recurrence" };
      if (hasChildren) return { ok: false, patch: {} };
      const normalized = text.toLowerCase();
      if (task.milestone && DONE_TOKENS.includes(normalized)) return { ok: true, patch: { progress: 100 } };
      if (task.milestone && (NOT_DONE_TOKENS.includes(normalized) || normalized === "")) return { ok: true, patch: { progress: 0 } };
      if (text === "%") return { ok: false, patch: {} };
      const value = Number(text.replace(/%$/, ""));
      if (!Number.isFinite(value) || value < 0 || value > 100) return { ok: false, patch: {} };
      return { ok: true, patch: { progress: value } };
    }
    case "predecessors": {
      if (emptyMark(text)) return { ok: true, patch: { predecessors: [] } };
      const parsed = parseDepInput(text, noToId);
      // TSVもアプリ内の行コピーと同じく、自己参照を除いた別の予定を保存しない。
      if (parsed.deps.some(dep => dep.id === task.id)) return { ok: false, patch: {}, error: "self-reference" };
      if (parsed.errors.length || !parsed.deps.length) return { ok: false, patch: {} };
      return { ok: true, patch: { predecessors: parsed.deps } };
    }
    default:
      return { ok: false, patch: {} };
  }
}

export function taskRowText(task, context) {
  return WBS_EDITABLE_COLUMNS.map(column => taskCellText(task, column, context)).join("\t");
}

/** TSVの1行を対象タスクへ貼り付ける。互換性のない列はerrors、保護された繰り返し項目・曖昧な参照・自己参照は行全体を拒否する。 */
export function taskRowPatch(task, text, context) {
  const values = String(text ?? "").replace(/\r/g, "").split("\n")[0].split("\t");
  const patch = {};
  const errors = [];
  let error;
  WBS_EDITABLE_COLUMNS.forEach((column, index) => {
    if (index >= values.length) return;
    const parsed = taskCellPatch(task, column, values[index], context);
    if (parsed.ok) Object.assign(patch, parsed.patch);
    else {
      errors.push(column);
      if (parsed.error) error = parsed.error;
    }
  });
  return error ? { patch: {}, errors, error } : { patch, errors };
}

/** アプリ内の行コピーでは型を保ったまま貼り付け、ID・階層・行順などの構造情報は変更しない。 */
export function copiedTaskRowPatch(source, target, targetHasChildren, sourceHasChildren = false) {
  if (typeof source?.name !== "string") return null;
  // 先行タスクを一部だけ落とすと別の依存関係で日程が保存される。参照セルと同じく行全体を拒否する。
  if (source.predecessors != null && (!Array.isArray(source.predecessors) ||
    source.predecessors.some(dep => !dep?.id || dep.id === target.id))) return null;
  if (source.sprintIds != null && !Array.isArray(source.sprintIds)) return null;
  const patch = {
    name: source.name || "",
    predecessors: (source.predecessors || []).map(dep => ({ ...dep })),
  };
  if (targetHasChildren || sourceHasChildren) return patch;

  patch.sprintIds = [...(source.sprintIds || [])];
  if (!target.recurrence) patch.progress = source.progress || 0;
  const copiedStart = source.milestone && source.milestoneMode === "fixed" ? source.fixedDate : source.startDate;
  if (target.milestone) {
    patch.startDate = copiedStart || "";
    patch.fixedDate = copiedStart || "";
    if (source.milestone) patch.milestoneMode = source.milestoneMode || "flexible";
  } else {
    patch.startDate = copiedStart || "";
    if (!source.milestone) {
      patch.duration = source.duration;
      patch.assigneeId = source.assigneeId || null;
    }
  }
  return patch;
}
