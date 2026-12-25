import { toISO } from "./calendar.js";
import { decimalRatio } from "./effortPrecision.js";
import { expandRecurringTasks, isRecurringTask, isOccurrenceTask, isRecurringSummaryTask, occurrenceLoads } from "./recurrence.js";

import { buildFlatList, effectivePredecessors } from "./taskTree.js";
import {
  dailyLoads, createCapacityLedger, allocateWork, commitAllocation,
  DAILY_CAPACITY, ALLOCATION_SEARCH_WORKDAYS, allocationExceedsCapacity,
} from "./workAllocation.js";

// Recurrence expansion can produce thousands of leaves. Index group membership once
// per pass rather than running isGroupId's linear scan for each synthetic occurrence.
function indexScheduleTree(tasks) {
  const summaryIds = new Set(), childrenById = new Map();
  for (const task of tasks) {
    if (isRecurringSummaryTask(task)) summaryIds.add(task.id);
    if (task.parentId == null) continue;
    summaryIds.add(task.parentId);
    if (!childrenById.has(task.parentId)) childrenById.set(task.parentId, []);
    childrenById.get(task.parentId).push(task);
  }
  return { summaryIds, childrenById };
}

// 工数の連続配分は workAllocation.js が正。従来どおり scheduling.js からも参照できるよう再エクスポートする。
export { dailyLoads };

/* =========================================================================================
   スケジューリング・エンジン（CPM: 4種の依存関係 + リード/ラグ、固定マイルストーンからの逆算、
   クリティカルパス判定）と、リソース平準化のヒューリスティック（優先度付き Serial SGS）
   ------------------------------------------------------------------------------------------
   依存関係のみを満たす最早/最遅日程は「先行制約下での完了時刻最小化」という線形計画問題の
   双対（最長経路問題）を topological order で 1 パス解くことで厳密に求まる（CPM ⇔ LP 双対）。
   一方、資源上限を同時に満たす最適化（RCPSP）はNP困難で、ブラウザ内で真の整数計画法ソルバーを
   持たずに厳密解を出すのは非現実的なため、フロートが小さいタスクを優先する Serial Schedule
   Generation Scheme（優先度付き貪欲法）で近似する。各タスクの工数は、担当者の空き容量に応じて
   早い日から日別に割り当てる（途中に非割当日を挟んでタスク期間を延長する。workAllocation.js）。
   ========================================================================================= */

/**
 * @typedef {Object} ScheduleEntry
 * runCPM/levelResources/rollupSummaries が taskId ごとに返すスケジュール計算結果（schedule Map の値）。
 * @property {string} [ES] - 最早開始日（リーフのみ有効。グループはロールアップ後のmin開始日）
 * @property {string} [EF] - 最早終了日
 * @property {string} [LS] - 最遅開始日
 * @property {string} [LF] - 最遅終了日
 * @property {number} float - フロート（稼働日数）。グループは常に0
 * @property {boolean} critical - クリティカルパス上かどうか（float<=0）。グループは配下いずれかがcriticalならtrue
 * @property {boolean} [governed] - 固定マイルストーンの逆算（LS/LF）を表示スケジュールに使っているか
 * @property {string} schedStart - 表示用の開始日
 * @property {string} schedFinish - 表示用の終了日
 * @property {number} progress - 進捗率（グループは配下の単純平均、シリーズは計算期間内の非スキップ回の単純平均）
 * @property {boolean} [skipped] - スキップした各回。日程・依存関係は保持し、負荷とシリーズ進捗平均から除外する
 * @property {boolean} [isSummary] - グループ（サマリー行）のロールアップ結果かどうか
 * @property {Array<Object>} [occurrences] - Fixed synthetic instances on a recurring-series summary.
 * @property {Object} [recurrenceMetadata] - Actual/requested horizon and explicit truncation/invalid-input flags.
 * @property {import("./workAllocation.js").TaskAllocation} [allocation] - 日別割当（buildDisplaySchedule がリーフに付与。
 *   ガント・リソース負荷・進捗表示はこれだけを参照する）
 */

/**
 * 先行タスクの確定日程から、依存関係（type/lag）を満たす後続タスクの最早開始日候補を1つ求める
 * （フォワードパス用）。
 * @param {import("./calendar.js").Calendar} cal
 * @param {import("./deps.js").Dependency} dep
 * @param {{start: string, finish: string}} predDates - 先行タスクの開始日・終了日
 * @param {number} succDuration - 後続タスクの工数（人日）
 * @param {string|null} [fixedDate] - 後続の固定期日。工数0なら休日の終了制約もそのまま扱う。
 * @returns {{start: string}}
 */
export function candidateFromDep(cal, dep, predDates, succDuration, fixedDate = null) {
  const { type, lag } = dep;
  if (type === "FS") return { start: cal.shift(predDates.finish, 1 + lag) };
  if (type === "SS") return { start: cal.shift(predDates.start, lag) };
  // FF / SF
  const f = cal.shift(type === "FF" ? predDates.finish : predDates.start, lag);
  if (fixedDate && succDuration <= 0) return { start: f };
  return { start: succDuration <= 0 ? cal.snapForward(f) : cal.startFromEnd(cal.snapForward(f), succDuration) };
}

/**
 * 後続タスクの最遅日程から、依存関係（type/lag）を満たす先行タスクの最遅終了日候補を1つ求める
 * （バックワードパス用）。
 * @param {import("./calendar.js").Calendar} cal
 * @param {import("./deps.js").Dependency} dep
 * @param {{start: string, finish: string}} succLateDates - 後続タスクのLS/LF
 * @param {number} predDuration - 先行タスクの工数（人日）
 * @returns {{finish: string}}
 */
export function candidateForPredFromSucc(cal, dep, succLateDates, predDuration) {
  const { type, lag } = dep;
  if (type === "FS") return { finish: cal.shift(succLateDates.start, -(1 + lag)) };
  if (type === "SS") {
    const s = cal.shift(succLateDates.start, -lag);
    return { finish: predDuration <= 0 ? s : cal.endFromStart(cal.snapBackward(s), predDuration) };
  }
  if (type === "FF") return { finish: cal.shift(succLateDates.finish, -lag) };
  // SF
  const s = cal.shift(succLateDates.finish, -lag);
  return { finish: predDuration <= 0 ? s : cal.endFromStart(cal.snapBackward(s), predDuration) };
}

export function topoOrder(ids, edgesByTo) {
  const indeg = {}; ids.forEach(id => (indeg[id] = 0));
  const out = {}; ids.forEach(id => (out[id] = []));
  ids.forEach(id => (edgesByTo[id] || []).forEach(d => {
    if (indeg[d.id] === undefined) return;
    out[d.id].push(id); indeg[id]++;
  }));
  const q = ids.filter(id => indeg[id] === 0);
  const order = [];
  const seen = new Set();
  while (q.length) {
    const n = q.shift();
    if (seen.has(n)) continue;
    seen.add(n); order.push(n);
    (out[n] || []).forEach(m => { indeg[m]--; if (indeg[m] === 0) q.push(m); });
  }
  // サイクル等で漏れたタスクは末尾に追加（安全側フォールバック）
  ids.forEach(id => { if (!seen.has(id)) order.push(id); });
  return order;
}

/**
 * プロジェクト全体の開始日を、開始日が入力されている全タスクのうち最も早い日付として求める。
 * 開始日を持つタスクが1つも無い場合は fallback（未指定なら実行時の当日）を返す。
 * runCPM / levelResources に projectStart を渡す前段の共通ロジック（App と CLI で共有する）。
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {string} [fallback] - 開始日を持つタスクが無い場合に返す日付（YYYY-MM-DD）
 * @returns {string} YYYY-MM-DD
 */
export function deriveProjectStart(tasks, fallback) {
  const dates = (tasks || []).filter(t => t && t.startDate).map(t => t.startDate);
  if (dates.length) return dates.reduce((a, b) => (a < b ? a : b));
  return fallback || toISO(new Date());
}

/**
 * タスクに紐付く複数スプリントのうち、最も早い開始日（稼働日補正済み）を「希望開始日の下限」として返す。
 * 紐付くスプリントが無い／いずれも開始日未設定の場合は null。runCPM・levelResources で共通利用する。
 * @param {string[]|undefined} sprintIds
 * @param {Record<string, import("./taskTree.js").Sprint>} sprintById
 * @param {import("./calendar.js").Calendar} cal
 * @returns {string|null}
 */
export function earliestSprintFloor(sprintIds, sprintById, cal) {
  let floor = null;
  (sprintIds || []).forEach(id => {
    const sp = sprintById[id];
    if (!sp || !sp.startDate) return;
    const f = cal.snapForward(sp.startDate);
    if (floor === null || f < floor) floor = f;
  });
  return floor;
}

export function fixedMilestoneDate(task) {
  return task.milestone && task.milestoneMode === "fixed" && task.fixedDate ? task.fixedDate : null;
}

// カレンダーを後から変更しても、記録済みの着手日は動かさない。
// 工数の割当と終了日の計算は従来どおり稼働日から始める。固定期日は固有の制約を優先する。
function snapTaskStart(cal, start, fixedDate, pinnedByProgress) {
  if (start === fixedDate || (pinnedByProgress && !fixedDate)) return start;
  return cal.snapForward(start);
}

/**
 * tasks: フラット配列（親子とも含む）。leafのみが依存関係・工数を持つ。
 * グループ（親タスク）を先行タスクとして参照した場合は、そのグループのロールアップ区間
 * （配下タスクの最早/最遅）を使って解決する。子から親グループへの辺も含めて順序を決め、
 * すべての子を計算した時点でグループの日程を求め、後続の順算に使う。
 * 戻り値: Map taskId -> { ES,EF,LS,LF,float,critical,governed,schedStart,schedFinish }
 *
 * opts.respectManualPins（既定 true）: true の場合、開始日が入力済みのタスクは、先行タスクの
 * 有無に関わらずその日付をそのままES算出の起点として使い、依存関係による自動的な後ろ倒しを行わない
 * （＝ユーザーが「自動スケジューリング実行」を押すまで、手入力した開始日をCPMが上書きしない）。
 * 「自動スケジューリング実行」自体が行う純粋な依存関係ベースの再計算では false を渡す。
 * ただし進捗率が入力済み（progress > 0）のタスクは、respectManualPins の値に関わらず常に
 * 現在の開始日をES算出の起点として固定する（＝着手済みタスクは自動スケジューリングの対象外）。
 *
 * schedStart/schedFinish（表示スケジュール）は、固定マイルストーン自身（fixedDateに固定表示
 * する必要があるタスク）だけバックワードパス（LS/LF）を使う。それ以外のタスク（固定マイルストーン
 * に辿り着く依存チェーン上の governed タスクを含む）は、モード・respectManualPins・進捗率に
 * 関わらず常にフォワードパス（ES/EF）を使う。
 * これにより、マイルストーンを柔軟⇔固定に切り替えただけでは（＝「自動スケジューリング実行」を
 * 押すまでは）、固定マイルストーン自身の日付が表示されるだけで、それ以外のタスクの表示日程は
 * 一切変化しない（依存チェーン上のタスクがバックワードパスへ「引っ張られて」後ろ倒しに見える、
 * という挙動を避けるため）。「自動スケジューリング実行」（respectManualPins=false）を押した
 * 場合も同様にES/EFを使うため、governed タスクは「マイルストーンに合わせて後ろ倒しにする」の
 * ではなく「条件を満たす直近の日程に詰める」形で書き戻される。
 *
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {import("./calendar.js").Calendar} cal
 * @param {string} projectStart - プロジェクト全体の開始日（YYYY-MM-DD）
 * @param {import("./taskTree.js").Sprint[]} sprints
 * @param {{respectManualPins?: boolean}} [opts]
 * @returns {{result: Map<string, ScheduleEntry>, projectEnd: string}}
 */
export function runCPM(tasks, cal, projectStart, sprints, opts = {}) {
  tasks = expandRecurringTasks(tasks);
  const { summaryIds, childrenById } = indexScheduleTree(tasks);
  const respectManualPins = opts.respectManualPins !== false;
  const leaves = tasks.filter(t => !summaryIds.has(t.id));
  const leafIds = leaves.map(t => t.id);
  const byId = {}; tasks.forEach(t => (byId[t.id] = t));
  const sprintById = {}; (sprints || []).forEach(s => (sprintById[s.id] = s));

  function forwardPass() {
    // 依存診断と同じく「先行 → リーフ」と「子 → 親」を同じグラフにする。
    // グループ自身の先行条件は effectivePredecessors で配下のリーフに継承される。
    const edgesByTo = Object.create(null);
    const succsOf = Object.create(null);
    leafIds.forEach(id => { succsOf[id] = []; });
    tasks.forEach(t => {
      if (summaryIds.has(t.id)) {
        edgesByTo[t.id] = childrenById.get(t.id) || [];
        return;
      }
      const preds = effectivePredecessors(byId, t).filter(dep => Object.hasOwn(byId, dep.id));
      edgesByTo[t.id] = preds;
      // 逆算には従来どおりリーフ間の依存だけを使う。所属関係は工数を持たない。
      preds.forEach(dep => {
        if (succsOf[dep.id]) succsOf[dep.id].push({ to: t.id, type: dep.type, lag: dep.lag });
      });
    });

    const order = topoOrder(tasks.map(t => t.id), edgesByTo);
    const ES = {}, EF = {};
    order.forEach(id => {
      const t = byId[id];
      const preds = edgesByTo[id];
      if (summaryIds.has(id)) {
        preds.forEach(child => {
          const start = ES[child.id], finish = EF[child.id];
          if (!start) return; // 空の繰り返し系列、または循環時にまだ計算できない子
          if (!ES[id] || start < ES[id]) ES[id] = start;
          if (!EF[id] || finish > EF[id]) EF[id] = finish;
        });
        return;
      }
      if (isOccurrenceTask(t)) { ES[id] = t.startDate; EF[id] = t.endDate; return; }
      const fixedDate = fixedMilestoneDate(t);
      let best = null;
      preds.forEach(dep => {
        const predDates = { start: ES[dep.id], finish: EF[dep.id] };
        if (!predDates.start) return;
        const cand = candidateFromDep(cal, dep, predDates, t.duration, fixedDate);
        if (best === null || cand.start > best) best = cand.start;
      });
      let start;
      const pinnedByProgress = (t.progress || 0) > 0 && !!t.startDate;
      if (pinnedByProgress || (respectManualPins && t.startDate)) {
        // 開始日が手入力されているタスク、または進捗率が入力済み（着手済み）のタスクは、
        // 先行タスクの有無に関わらずその日付を固定の起点とする（依存関係による自動的な
        // 後ろ倒しをしない）。進捗率入力済みタスクは「自動スケジューリング実行」でも上書きしない。
        start = t.startDate;
      } else {
        // 先行のない固定点では、過去の遅延による開始日を自動実行の起点にしない。
        const origin = !respectManualPins && fixedDate
          ? (t.duration > 0 ? cal.startFromEnd(fixedDate, t.duration) : fixedDate)
          : t.startDate;
        start = best ?? (origin || projectStart);
      }
      start = snapTaskStart(cal, start, fixedDate, pinnedByProgress);
      // スプリントは依存関係・固定マイルストーンより優先度が低い「希望開始日の下限」として扱う。
      // 依存関係から求めた開始日（best）がスプリント開始日より前の場合のみ、スプリント開始日まで後ろ倒しする
      // （後ろ倒しのみ・前倒しはしない）。バックワードパス（LS/LF、固定マイルストーンの逆算）には一切関与しない。
      // 複数スプリントが紐付いている場合は、そのうち最も早い開始日を下限として使う
      // （タスクは最も早く割り当てられたスプリントの開始と同時に着手できる、という扱い）。
      // 着手済みの開始日と固定期日は動かさず、期間外なら detectSprintConflicts で知らせる。
      const sprintFloor = pinnedByProgress || fixedDate ? null : earliestSprintFloor(t.sprintIds, sprintById, cal);
      if (sprintFloor && sprintFloor > start) start = sprintFloor;
      ES[id] = start;
      EF[id] = t.duration <= 0 ? start : cal.endFromStart(start, t.duration);
    });
    return { ES, EF, order: order.filter(id => !summaryIds.has(id)), succsOf };
  }

  const { ES, EF, order, succsOf } = forwardPass();

  // Occurrence overrides may place every actual leaf before the stored series origin.
  // Only an empty schedule falls back to projectStart; it is not a finish-date floor.
  const projectEnd = leafIds.reduce((mx, id) => (EF[id] && (!mx || EF[id] > mx) ? EF[id] : mx), null) ?? projectStart;

  const LS = {}, LF = {};
  [...order].reverse().forEach(id => {
    const t = byId[id];
    const succs = succsOf[id];
    if (isOccurrenceTask(t)) { LS[id] = t.startDate; LF[id] = t.endDate; return; }
    let finish;
    // フォワードパスの projectEnd は固定期日より早いことがある。
    // 後続からの逆算で期日そのものを前倒しせず、矛盾は表示日程で検出する。
    const fixedDate = fixedMilestoneDate(t);
    if (fixedDate || succs.length === 0) {
      finish = fixedDate || projectEnd;
    } else {
      let best = null;
      succs.forEach(dep => {
        if (!LS[dep.to]) return;
        const cand = candidateForPredFromSucc(cal, dep, { start: LS[dep.to], finish: LF[dep.to] }, t.duration);
        if (best === null || cand.finish < best) best = cand.finish;
      });
      finish = best !== null ? best : projectEnd;
    }
    LF[id] = finish;
    LS[id] = t.duration <= 0 ? finish : cal.startFromEnd(finish, t.duration);
  });

  // 固定マイルストーン自身（fixedDateに固定表示する必要があるタスク）だけがバックワードパス
  // （LS/LF）を使う。それ以外のタスクは常にフォワードパス（ES/EF）を使う（詳細は関数先頭のコメント）。
  const fixedMilestoneIds = new Set(leaves.filter(t => t.milestone && t.milestoneMode === "fixed").map(t => t.id));
  const result = new Map();
  leafIds.forEach(id => {
    const float = cal.workdaysBetween(ES[id], LS[id]);
    const t = byId[id];
    const useBackward = fixedMilestoneIds.has(id);
    result.set(id, {
      ES: ES[id], EF: EF[id], LS: LS[id], LF: LF[id],
      float, critical: float <= 0,
      governed: useBackward,
      schedStart: useBackward ? LS[id] : ES[id],
      schedFinish: useBackward ? LF[id] : EF[id],
      progress: typeof t.progress === "number" ? t.progress : 0,
      ...(isOccurrenceTask(t) ? { id: t.id, seriesId: t.seriesId, occurrenceDate: t.occurrenceDate, isOccurrence: true, startDate: t.startDate, endDate: t.endDate, skipped: t.skipped } : {}),
    });
  });

  rollupSummaries(tasks, result);

  return { result, projectEnd };
}

// 0%（未着手）と100%（完了）だけは、端数の四捨五入で作らない。
function summaryProgress(values) {
  if (!values.length) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const whole = Math.round(mean);
  if (whole > 0 && whole < 100) return whole;
  if (values.every(value => value === values[0])) return values[0];

  // 境界では小数2桁まで表示する。0.29 と 0 の平均も 0.27 と 0.02 の平均も
  // 同じ 0.145 なので、十進数で足してから一度だけ丸める。
  let sum = 0n, scale = 1n;
  for (const value of values) {
    const part = decimalRatio(value);
    if (part.scale > scale) {
      sum *= part.scale / scale;
      scale = part.scale;
    }
    sum += part.units * (scale / part.scale);
  }
  const divisor = BigInt(values.length) * scale;
  const finer = Number((sum * 100n + divisor / 2n) / divisor) / 100;
  if (finer > 0 && finer < 100) return finer;
  // さらに細かい進捗は平均値を保持する。浮動小数点の表現限界でも状態を守る。
  if (mean >= 100) return values.find(value => value < 100);
  if (mean <= 0) return values.find(value => value > 0);
  return mean;
}

/** 各グループタスクのロールアップを result（taskId -> スケジュール結果）に書き込む。
 *  子の schedStart/schedFinish の範囲・critical有無・進捗率（子タスクの単純平均）を、
 *  リーフからグループへ再帰的に積み上げる。result にはリーフタスクの結果が事前に入っている必要があり、
 *  グループの結果はこの関数が result に追加・上書きする（副作用あり）。
 *  runCPM の通常計算・リソース平準化後の再ロールアップの両方から呼ばれる共通ロジック。
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {Map<string, ScheduleEntry>} result - リーフの結果が入った状態で渡す。グループの結果を追加・上書きする
 * @returns {Map<string, ScheduleEntry>} 引数の result と同一の参照
 */
export function rollupSummaries(tasks, result) {
  tasks = expandRecurringTasks(tasks);
  const { summaryIds, childrenById } = indexScheduleTree(tasks);
  const byId = new Map(tasks.map(t => [t.id, t]));
  const summaries = tasks.filter(t => summaryIds.has(t.id));
  function rollup(id) {
    const children = childrenById.get(id) || [];
    const task = byId.get(id);
    const recurring = isRecurringSummaryTask(task);
    let min = null, max = null, anyCritical = false;
    const progressValues = [];
    children.forEach(c => {
      const r = summaryIds.has(c.id) ? rollup(c.id) : result.get(c.id);
      if (!r) return;
      if (min === null || r.schedStart < min) min = r.schedStart;
      if (max === null || r.schedFinish > max) max = r.schedFinish;
      if (r.critical) anyCritical = true;
      if (typeof r.progress === "number" && !(recurring && c.skipped)) progressValues.push(r.progress);
    });
    const progress = summaryProgress(progressValues);
    const r = { ES: min, EF: max, LS: min, LF: max, float: 0, critical: anyCritical, governed: false, schedStart: min, schedFinish: max, isSummary: true, progress };
    if (recurring) {
      r.occurrences = children.filter(t => isOccurrenceTask(t)).map(t => ({ ...t, ...result.get(t.id) }));
      r.recurrenceMetadata = task.recurrenceMetadata;
    }
    result.set(id, r);
    return r;
  }
  // 深い階層でも正しく処理できるようルートのサマリーから再帰
  tasks.filter(t => !t.parentId).forEach(t => { if (summaryIds.has(t.id)) rollup(t.id); });
  summaries.forEach(t => { if (!result.has(t.id)) rollup(t.id); });
  return result;
}


function fixedCapacityWarning(task, resource) {
  return {
    code: "fixed-occurrence-capacity-exceeded", taskId: task.seriesId,
    params: { taskName: task.name, resourceName: resource.name, duration: task.duration,
      occurrenceId: task.id, occurrenceDate: task.occurrenceDate, seriesId: task.seriesId,
      dailyCapacity: DAILY_CAPACITY, weeklyCapacity: resource.weeklyCapacity || 0,
      monthlyCapacity: resource.monthlyCapacity || 0, start: task.startDate, finish: task.endDate },
  };
}

/** リソース稼働上限を考慮した平準化（優先度付き Serial SGS）。
 *  依存関係を満たす最短開始日を基準にした前進スケジューリングで計算する
 *  （固定マイルストーンからの逆算とは同時併用しない簡易化）。
 *  タスクに手入力の開始日（startDate）がある場合は、依存関係の有無に関わらず
 *  「後ろ倒しのみの下限（フロア）」として適用する（前倒しはしない）。
 *  担当者付きのタスクは、探索開始日から早い日順に、担当者の空き容量（日次1人日・週次・月次の各上限の
 *  残り）の範囲で工数を日別に割り当てる（allocateWork）。割当のない稼働日を挟んでよく（中断を一律に
 *  許可する）、最初に割り当てた日を開始日、工数を割り当て終えた日を終了日とする。処理順は
 *  フロートが小さい順→WBS順で、先に確定したタスクが早い日の容量を使う（直列割当）。
 *  進捗率が入力済み（着手済み）のタスクは、依存関係・スプリント・手入力開始日による調整を行わず
 *  現在の開始日に固定し、工数の全量を開始日から稼働上限内で割り当てる。処理順は未着手タスクと同じ
 *  優先順のまま（「自動スケジューリング実行」の後に着手済みにしても表示が動かないようにするため）。
 *  探索上限（2,000稼働日）内に割り当てきれない場合は、探索開始日（着手済みは開始日）からの連続配置に
 *  戻して負荷を登録し、稼働上限を満たしていないことを警告する（探索終端の日付を確定しない）。
 *  warnings は稼働上限内での割当不成立だけを返す（固定マイルストーンの期日超過は dependencyIssues.js が扱う）。
 *  warnings の各要素は文言ではなくコード＋パラメータ（LevelWarning）で、文言は src/lib/i18n.js の formatLevelWarning で作る。
 *  resources に空配列を渡すと稼働上限を一切見ないため、「依存関係・手入力開始日・スプリントの下限を
 *  すべて満たす最短の配置」を求める用途にも使える（autoScheduleStartDates の平準化OFF時）。
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {Map<string, ScheduleEntry>} cpmResult - runCPM の計算結果（フロートの優先度付けに使う）
 * @param {import("./taskTree.js").Resource[]} resources
 * @param {import("./calendar.js").Calendar} cal
 * @param {import("./taskTree.js").Sprint[]} sprints
 * @returns {{placed: Record<string, {start: string, finish: string}>, warnings: LevelWarning[], allocations: Record<string, import("./workAllocation.js").TaskAllocation>}}
 *   allocations: 工数が正のリーフの日別割当（担当者の稼働上限を見ないタスクは連続配分）
 */
export function levelResources(tasks, cpmResult, resources, cal, sprints) {
  tasks = expandRecurringTasks(tasks);
  const { summaryIds, childrenById } = indexScheduleTree(tasks);
  const leaves = tasks.filter(t => !summaryIds.has(t.id));
  const byId = {}; tasks.forEach(t => (byId[t.id] = t));
  const leafIdSet = new Set(leaves.map(t => t.id));
  const sprintById = {}; (sprints || []).forEach(s => (sprintById[s.id] = s));

  // リーフを直接参照する先行タスクと、グループを参照する先行タスクを分けて持つ。
  // グループ参照は「そのグループ配下の全リーフが確定してから」初めて解決できるため、
  // isReady 側で待ち合わせたうえで、確定済みの配下リーフからロールアップして候補日を求める。
  const leafPredsOf = {}, groupPredsOf = {};
  leaves.forEach(t => {
    const eff = effectivePredecessors(byId, t);
    leafPredsOf[t.id] = eff.filter(d => leafIdSet.has(d.id)).map(d => ({ from: d.id, type: d.type, lag: d.lag }));
    groupPredsOf[t.id] = eff.filter(d => summaryIds.has(d.id)).map(d => ({ from: d.id, type: d.type, lag: d.lag }));
  });

  const groupLeavesCache = {};
  function descendantLeavesOf(groupId) {
    if (groupLeavesCache[groupId]) return groupLeavesCache[groupId];
    const out = [];
    const stack = [groupId];
    while (stack.length) {
      const id = stack.pop();
      (childrenById.get(id) || []).forEach(t => {
        if (leafIdSet.has(t.id)) out.push(t.id); else stack.push(t.id);
      });
    }
    groupLeavesCache[groupId] = out;
    return out;
  }

  // WBS表示順（アウトライン上での並び順）。同じフロートのタスクが競合した場合、
  // WBSの早い順（＝表示順が先のタスク）を優先して確定させるためのタイブレークに使う。
  const wbsOrder = {};
  buildFlatList(tasks, new Set()).forEach(t => { wbsOrder[t.id] = t.taskNo; });

  const resById = {}; resources.forEach(r => (resById[r.id] = r));
  const ledger = createCapacityLedger();

  const placed = {};
  const allocations = {};
  const warnings = [];
  // Fixed calendar occurrences reserve their full load before movable work, regardless
  // of WBS order, float, progress, dependencies, sprints or the workday calendar.
  const fixed = leaves.filter(t => isOccurrenceTask(t));
  fixed.forEach(task => {
    placed[task.id] = { start: task.startDate, finish: task.endDate };
    const alloc = occurrenceLoads(task);
    if (task.duration > 0) allocations[task.id] = { alloc, idle: [] };
    if (task.assigneeId && resById[task.assigneeId]) commitAllocation(ledger, task.assigneeId, task.id, alloc);
  });
  fixed.forEach(task => {
    const resource = resById[task.assigneeId];
    const allocation = allocations[task.id];
    if (!resource || !allocation || !allocationExceedsCapacity(ledger, resource, allocation.alloc)) return;
    allocation.overCapacity = true;
    warnings.push(fixedCapacityWarning(task, resource));
  });

  function isReady(id) {
    if (!leafPredsOf[id].every(d => placed[d.from])) return false;
    return groupPredsOf[id].every(dep => descendantLeavesOf(dep.from).every(leafId => placed[leafId]));
  }
  function groupRollupFromPlaced(groupId) {
    let min = null, max = null;
    descendantLeavesOf(groupId).forEach(id => {
      const p = placed[id];
      if (!p) return;
      if (min === null || p.start < min) min = p.start;
      if (max === null || p.finish > max) max = p.finish;
    });
    return { start: min, finish: max };
  }

  /** 担当者の稼働上限を見て割り当てるタスクか（担当者がリソースに存在し、工数が正）。 */
  const usesCapacity = task => !!(task.assigneeId && task.duration > 0 && resById[task.assigneeId]);

  /** 稼働上限を見ずに、開始日からの連続する稼働日に配置する（担当者未設定・工数0など）。 */
  function placeContiguous(task, start) {
    placed[task.id] = { start, finish: task.duration <= 0 ? start : cal.endFromStart(start, task.duration) };
    if (task.duration > 0) allocations[task.id] = { alloc: dailyLoads(cal, start, task.duration), idle: [] };
  }

  /** 担当者の空き容量に応じて工数を日別に割り当てて確定する。pinned は着手済みで開始日を固定する場合。 */
  function placeWithCapacity(task, start, pinned) {
    const resource = resById[task.assigneeId];
    const r = allocateWork(ledger, resource, cal, start, task.duration, { pinned });
    if (r.ok) {
      commitAllocation(ledger, resource.id, task.id, r.alloc);
      placed[task.id] = { start: pinned ? start : r.alloc[0].date, finish: r.alloc[r.alloc.length - 1].date };
      allocations[task.id] = { alloc: r.alloc, idle: r.idle };
      return;
    }
    // 割当不成立は遠い未来への配置成功ではない。探索開始日からの連続配置に戻すことで、
    // 自動実行の書き戻し・表示の再計算のたびにさらに先送りされることも防ぐ。
    const alloc = dailyLoads(cal, start, task.duration);
    // 上限超過のままでも実際に表示する負荷を登録し、他タスクの計算から消さない。
    commitAllocation(ledger, resource.id, task.id, alloc);
    placed[task.id] = { start, finish: cal.endFromStart(start, task.duration) };
    allocations[task.id] = { alloc, idle: [], overCapacity: true };
    warnings.push({
      code: "capacity-exceeded",
      taskId: task.id,
      params: {
        taskName: task.name, resourceName: resource.name, duration: task.duration,
        dailyCapacity: DAILY_CAPACITY, weeklyCapacity: resource.weeklyCapacity || 0, monthlyCapacity: resource.monthlyCapacity || 0,
        searchWorkdays: ALLOCATION_SEARCH_WORKDAYS, start,
      },
    });
  }

  // この平準化中にフロートとWBS順は変わらない。未配置の優先順を一度だけ決め、
  // 配置のたびに先頭から依存条件を再確認する。循環で全件が待機中なら先頭を採用する。
  const remaining = new Set(leaves.filter(t => !isOccurrenceTask(t)).map(t => t.id).sort((a, b) => {
    const fa = cpmResult.get(a)?.float ?? 0, fb = cpmResult.get(b)?.float ?? 0;
    if (fa !== fb) return fa - fb;
    return (wbsOrder[a] ?? 999999) - (wbsOrder[b] ?? 999999);
  }));
  while (remaining.size) {
    let id = remaining.values().next().value;
    for (const candidate of remaining) {
      if (isReady(candidate)) { id = candidate; break; }
    }
    remaining.delete(id);
    const task = byId[id];
    // 進捗率が入力済み（着手済み）のタスクは、依存関係・スプリント・手入力開始日による調整を行わず
    // 現在の開始日に固定する。工数は開始日から稼働上限内で割り当てる（他タスクと同じ優先順で確定し、
    // 着手済みにしただけで割当の順序が変わらないようにする）。
    const hasProgress = (task.progress || 0) > 0;
    const fixedDate = fixedMilestoneDate(task);
    if (hasProgress && task.startDate) {
      const start = snapTaskStart(cal, task.startDate, fixedDate, hasProgress);
      if (usesCapacity(task)) placeWithCapacity(task, start, true);
      else placeContiguous(task, start);
      continue;
    }
    // まず依存関係から候補日を求める（CPMのforward passと同じ扱い）。
    let minStart = null;
    leafPredsOf[id].forEach(dep => {
      const p = placed[dep.from];
      if (!p) return;
      const cand = candidateFromDep(cal, dep, p, task.duration, fixedDate);
      if (minStart === null || cand.start > minStart) minStart = cand.start;
    });
    groupPredsOf[id].forEach(dep => {
      const g = groupRollupFromPlaced(dep.from);
      if (!g.start) return;
      const cand = candidateFromDep(cal, dep, g, task.duration, fixedDate);
      if (minStart === null || cand.start > minStart) minStart = cand.start;
    });
    // タスク自身の手入力「開始日」は、先行タスクの有無に関わらず「後ろ倒しのみの下限（フロア）」
    // として扱う（runCPM の respectManualPins=true と整合させるための扱い。ただし平準化では
    // 担当者の日次競合を解決する必要があるため、runCPM のような前倒しの固定はせず下限に留める）。
    // 開始日が空、または古い計算結果でも、固定期日より前には配置しない。
    // 先行タスクが間に合わない場合は従来どおり遅い日程を後続に伝える。
    if (task.startDate || fixedDate) {
      const fixedStart = fixedDate && task.duration > 0 ? cal.startFromEnd(fixedDate, task.duration) : fixedDate;
      const manualFloor = fixedStart && (!task.startDate || task.startDate <= fixedStart)
        ? fixedStart : cal.snapForward(task.startDate);
      if (minStart === null || manualFloor > minStart) minStart = manualFloor;
    }
    if (minStart === null) {
      minStart = cpmResult.get(id)?.ES || cal.snapForward(toISO(new Date()));
    }
    // CPMと同様、スプリント開始日は依存関係より優先度の低い下限として扱う（後ろ倒しのみ）。
    // 複数スプリントが紐付いている場合は、そのうち最も早い開始日を下限として使う。
    const sprintFloor = fixedDate ? null : earliestSprintFloor(task.sprintIds, sprintById, cal);
    if (sprintFloor && sprintFloor > minStart) minStart = sprintFloor;

    // 工数のない固定点が休日でも、その翌稼働日から後続作業を始められる。
    const start = minStart === fixedDate ? fixedDate : cal.snapForward(minStart);
    if (usesCapacity(task)) placeWithCapacity(task, start, false);
    else placeContiguous(task, start);
  }

  // 固定マイルストーンの期日超過は、平準化の ON/OFF に関わらず detectDependencyIssues
  // （src/lib/dependencyIssues.js）が表示スケジュールから判定する。ここで重ねて警告しない。
  return { placed, warnings, allocations };
}

/**
 * @typedef {Object} LevelWarning
 * リソース平準化の警告（稼働上限内での割当不成立）。
 * @property {"capacity-exceeded"|"fixed-occurrence-capacity-exceeded"} code
 * @property {string} taskId
 * @property {{taskName: string, resourceName: string, duration: number, dailyCapacity: number,
 *   weeklyCapacity: number, monthlyCapacity: number, searchWorkdays: number, start: string}} params
 *   weeklyCapacity・monthlyCapacity は上限なし（未設定・0）なら 0
 */

/**
 * 表示スケジュール（App の schedule useMemo・CLI computeSchedule の schedule）を組み立てる。
 * 平準化OFFでは runCPM の結果に、開始日からの連続配分の日別割当を付ける。平準化ONでは
 * levelResources の配置日と日別割当で各リーフを上書きし、グループを再ロールアップする。
 * どちらの場合もリーフ（工数が正）には allocation が付くため、ガント・リソース負荷・進捗表示は
 * 平準化のON/OFFで場合分けせずに allocation を参照できる。
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {Map<string, ScheduleEntry>} cpmResult - runCPM の結果（書き換えない）
 * @param {import("./taskTree.js").Resource[]} resources
 * @param {import("./calendar.js").Calendar} cal
 * @param {import("./taskTree.js").Sprint[]} sprints
 * @param {{leveling?: boolean}} [opts]
 * @returns {{schedule: Map<string, ScheduleEntry>, levelWarnings: LevelWarning[]}}
 */
export function buildDisplaySchedule(tasks, cpmResult, resources, cal, sprints, opts = {}) {
  tasks = expandRecurringTasks(tasks);
  const schedule = new Map(cpmResult);
  if (!opts.leveling) {
    tasks.forEach(t => {
      const s = schedule.get(t.id);
      if (!s || s.isSummary || !s.schedStart || !(t.duration > 0)) return;
      schedule.set(t.id, { ...s, allocation: { alloc: isOccurrenceTask(t) ? occurrenceLoads(t) : dailyLoads(cal, s.schedStart, t.duration), idle: [] } });
    });
    // Diagnose capacity conflicts for immovable occurrences even when leveling is off.
    const ledger = createCapacityLedger();
    const resourceById = new Map((resources || []).map(r => [r.id, r]));
    tasks.forEach(t => {
      const alloc = schedule.get(t.id)?.allocation?.alloc;
      if (alloc && resourceById.has(t.assigneeId)) commitAllocation(ledger, t.assigneeId, t.id, alloc);
    });
    const levelWarnings = [];
    tasks.filter(t => isOccurrenceTask(t)).forEach(t => {
      const resource = resourceById.get(t.assigneeId), s = schedule.get(t.id);
      if (!resource || !s?.allocation || !allocationExceedsCapacity(ledger, resource, s.allocation.alloc)) return;
      schedule.set(t.id, { ...s, allocation: { ...s.allocation, overCapacity: true } });
      levelWarnings.push(fixedCapacityWarning(t, resource));
    });
    rollupSummaries(tasks, schedule);
    return { schedule, levelWarnings };
  }
  const { placed, warnings, allocations } = levelResources(tasks, cpmResult, resources || [], cal, sprints);
  for (const [id, dates] of Object.entries(placed)) {
    const prev = schedule.get(id) || {};
    const next = { ...prev, schedStart: dates.start, schedFinish: dates.finish };
    if (allocations[id]) next.allocation = allocations[id];
    else delete next.allocation;
    schedule.set(id, next);
  }
  // サマリー行の再ロールアップ（runCPM と同じロジックを共有、進捗率は子タスクの単純平均）
  rollupSummaries(tasks, schedule);
  return { schedule, levelWarnings: warnings };
}

/** The displayed finish, also captured in version snapshots, can be earlier
 * than CPM's forward-pass finish for a fixed milestone. Only use the fallback
 * when no task has a scheduled finish (e.g. an empty recurrence). */
export function displayProjectEnd(schedule, fallback) {
  let latest = null;
  for (const { schedFinish } of schedule.values()) {
    if (schedFinish && (!latest || schedFinish > latest)) latest = schedFinish;
  }
  return latest ?? fallback;
}

/** computeAutoSchedule で、書き戻しと表示を一致させる反復の上限回数（通常は2回以内で収束する）。 */
const AUTO_SCHEDULE_MAX_ITERATIONS = 20;

/**
 * 「自動スケジューリング実行」（App.jsx runScheduling / CLI applyAutoSchedule）で、
 * 各リーフタスクの startDate に書き戻すべき開始日を求める。
 *
 * ベースは respectManualPins:false の CPM 結果の schedStart（固定マイルストーン自身は LS/LF、
 * それ以外は ES/EF ＝最短）。その CPM 結果を startDate へ反映した状態で levelResources を通し、
 * 配置日を採用する。opts.leveling が true のときは担当者の稼働上限を考慮して平準化し、
 * false のときはリソースを空にして（＝稼働上限を見ずに）依存関係だけを満たす配置に揃える。
 *
 * 平準化ONなのに CPM の（資源競合を見ない）日付を書き戻すと、書き戻した startDate が
 * 平準化ON時の表示スケジュールとずれる。その状態で着手済み（progress > 0）にすると
 * levelResources がそのタスクを startDate にピン留めするため、表示だけが平準化前の位置へ
 * 「戻る」ように見える不具合が起きる。それを防ぐため、平準化ON時は表示と一致する日付を書き戻す。
 * 平準化の処理順（フロート順）は、書き戻し前の CPM と書き戻し後の表示用 CPM とで異なりうるため、
 * 平準化ONでは書き戻した状態の表示（手入力の開始日を固定した runCPM ＋ levelResources）を計算し、
 * 表示の開始日が書き戻す日付と一致するまで反復する。
 *
 * 平準化OFFでも levelResources を通すのは、固定マイルストーンの後続タスクのため。CPM のフォワードパスは
 * 固定マイルストーンの ES（依存関係から求めた最早日）から後続タスクの日程を求めるが、書き戻す
 * 固定マイルストーン自身の日付（＝表示日）は LS（期日由来）なので、余裕のある固定マイルストーンの
 * 後続タスクが、表示上そのマイルストーンより前に開始してしまう（依存関係の矛盾として警告される）。
 * 書き戻す日付を下限にした配置をやり直すことで、後続タスクを表示中のマイルストーンの後ろに揃える。
 * 固定マイルストーン自身は、平準化OFFの表示が常に LS/LF を使うため、従来どおり CPM の LS を書き戻す。
 *
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {import("./calendar.js").Calendar} cal
 * @param {string} projectStart
 * @param {import("./taskTree.js").Sprint[]} sprints
 * @param {import("./taskTree.js").Resource[]} resources
 * @param {{leveling?: boolean}} [opts]
 * @returns {Map<string, string>} leafId -> 書き戻す開始日（YYYY-MM-DD）
 */
export function autoScheduleStartDates(tasks, cal, projectStart, sprints, resources, opts = {}) {
  return computeAutoSchedule(tasks, cal, projectStart, sprints, resources, opts).startDates;
}

/**
 * autoScheduleStartDates と同じ書き戻し日を求め、平準化ONで書き戻しと表示が一致したか（converged）も返す。
 * 反復の上限回数（opts.maxIterations、既定 AUTO_SCHEDULE_MAX_ITERATIONS）に達しても一致しなかった場合は
 * converged: false を返し、呼び出し側（App の「自動スケジューリング実行」・CLI の plan --reschedule）が
 * 利用者に知らせる（一致しないまま成功扱いにしない）。平準化OFFは反復しないため常に true。
 * @param {import("./taskTree.js").Task[]} tasks
 * @param {import("./calendar.js").Calendar} cal
 * @param {string} projectStart
 * @param {import("./taskTree.js").Sprint[]} sprints
 * @param {import("./taskTree.js").Resource[]} resources
 * @param {{leveling?: boolean, maxIterations?: number}} [opts]
 * @returns {{startDates: Map<string, string>, converged: boolean}}
 */
export function computeAutoSchedule(tasks, cal, projectStart, sprints, resources, opts = {}) {
  const auto = runCPM(tasks, cal, projectStart, sprints, { respectManualPins: false });
  const out = new Map();
  tasks.forEach(t => {
    // 親行はCPMの isSummary で判定し、各行から全タスクを再走査しない。
    if (isRecurringTask(t) || isOccurrenceTask(t)) return;
    const s = auto.result.get(t.id);
    if (s && s.schedStart && !s.isSummary) out.set(t.id, s.schedStart);
  });
  // CPM 結果を startDate に反映した状態で配置し直す（書き戻し後の表示条件と揃える）。
  const interim = tasks.map(t => (out.has(t.id) ? { ...t, startDate: out.get(t.id) } : t));
  const { placed } = levelResources(interim, auto.result, opts.leveling ? (resources || []) : [], cal, sprints);
  const byId = {}; tasks.forEach(t => (byId[t.id] = t));
  Object.entries(placed).forEach(([id, dates]) => {
    const t = byId[id];
    if (!t || isRecurringTask(t) || isOccurrenceTask(t)) return;
    if (!opts.leveling && t && t.milestone && t.milestoneMode === "fixed") return;
    if (dates && dates.start) out.set(id, dates.start);
  });
  let converged = true;
  if (opts.leveling) {
    // 書き戻した状態の表示（手入力の開始日を固定した runCPM ＋ 平準化）と一致するまで書き戻しを繰り返す。
    // 上の配置は respectManualPins:false の CPM のフロートで処理順を決めるが、表示は書き戻し後の開始日で
    // 求めたフロートで処理順を決めるため、担当者の容量を分け合うタスクの割当順が入れ替わり、表示だけが
    // 書き戻した日付からずれることがある。平準化では手入力の開始日が後ろ倒しのみの下限なので、
    // 各反復で日付は後ろにしか動かない。上限回数内に一致を確認できなければ converged: false を返す。
    converged = false;
    const maxIterations = opts.maxIterations ?? AUTO_SCHEDULE_MAX_ITERATIONS;
    for (let iter = 0; iter < maxIterations; iter++) {
      const written = tasks.map(t => (out.has(t.id) ? { ...t, startDate: out.get(t.id) } : t));
      const displayStart = deriveProjectStart(written, projectStart);
      const display = runCPM(written, cal, displayStart, sprints);
      const { placed: shown } = levelResources(written, display.result, resources || [], cal, sprints);
      let changed = false;
      Object.entries(shown).forEach(([id, dates]) => {
        if (!out.has(id) || !dates || !dates.start || dates.start === out.get(id)) return;
        out.set(id, dates.start);
        changed = true;
      });
      if (!changed) { converged = true; break; }
    }
  }
  return { startDates: out, converged };
}
