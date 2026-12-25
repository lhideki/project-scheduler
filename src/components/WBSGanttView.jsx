import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useImperativeHandle } from "react";
import { ScheduleDateInput } from "./ScheduleDateInput.jsx";
import {
  Plus, Trash2, ChevronRight, ChevronDown, Save, ZoomIn, ZoomOut,
  AlertTriangle, ArrowLeftRight, Info, Diamond, GripVertical, Zap, Flame,
  Undo2, Redo2, Copy, ClipboardPaste, Repeat2,
} from "lucide-react";
import { toISO, parseISO, cal_addDaysISO, isWeekend, nonWorkdaySegments } from "../lib/calendar.js";
import { idleSegments, consecutiveDateRuns, allocationProgressPoint, displayAllocationDays, DAILY_CAPACITY } from "../lib/workAllocation.js";
import { isRecurringTask, isISODate, MAX_RECURRENCE_SPAN_DAYS } from "../lib/recurrence.js";
import { uid, buildFlatList, previousSibling, allDescendantIds, prepareTaskRemoval } from "../lib/taskTree.js";
import { compareVersion } from "../lib/versionComparison.js";
import { sprintColorForId } from "../lib/sprints.js";
import { formatDependencyIssueMessage, dependencyIssueLabel } from "../lib/i18n.js";
import { copyTextToClipboard } from "../lib/exportUtils.js";
import { effortHundredths } from "../lib/effortPrecision.js";
import { copyVisibleGanttAsPng, escapeXmlText } from "../dom/ganttPngExport.js";
import {
  WBS_EDITABLE_COLUMNS, taskCellText, taskCellPatch, taskRowText, taskRowPatch, copiedTaskRowPatch,
  taskCellReference, copiedReferencePatch, taskRowSnapshot, copiedReferencesAvailable,
} from "../lib/wbsEditing.js";
import { resolveRowDrop } from "../lib/wbsRowDrop.js";
import { startPointerDrag, svgPointFromRef, makeDateScale } from "../dom/pointerDrag.js";
import { axisTier, buildTimeAxis, stepDayWidth, MIN_DAY_WIDTH, MAX_DAY_WIDTH } from "../lib/timeAxis.js";
import {
  ROW_H, ROW_H_BASE, GANTT_HEADER_H, DEFAULT_WBS_COLS, MIN_WBS_COL_WIDTHS,
} from "../constants.js";
import { IconBtn } from "./IconBtn.jsx";
import { ColResizeHandle } from "./ColResizeHandle.jsx";
import { resourceChoices, sprintChoices } from "../lib/assignmentChoices.js";
import { SprintMultiSelect } from "./SprintMultiSelect.jsx";
import { DepInput } from "./DepInput.jsx";
import { GanttDeps } from "./GanttDeps.jsx";
import { InazumaLine } from "./InazumaLine.jsx";
import { TaskDetailModal } from "./TaskDetailModal.jsx";
import { useI18n } from "./I18nProvider.jsx";
import { MilestoneProgress } from "./MilestoneProgress.jsx";

/* =========================================================================================
   8. WBS + ガントチャート ビュー
   ========================================================================================= */

// 既定の列幅では、非表示のスピンボタンが確保する領域で4文字目から欠ける。
// 長い値の閲覧時だけその領域を使い、フォーカス時にはブラウザの数値操作を戻す。
function numberCellClass(value) {
  const base = "bg-transparent outline-hidden w-full rounded-sm font-mono text-[11px] focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300";
  if (String(value ?? "").length <= 3) return base;
  return base + " not-focus:[appearance:textfield] [&:not(:focus)::-webkit-inner-spin-button]:appearance-none";
}

// Keep scroll updates local to the header. The PNG exporter and the calendar
// grid still use the full axis, including dates outside this window.
function GanttDateTicks({ paneRef, viewportWidth, ticks, tier, minorLabel, minorSubLabel }) {
  const [page, setPage] = useState(0);
  const size = Math.max(1024, viewportWidth);
  const windowed = ticks.length > 256;
  useEffect(() => {
    const pane = paneRef.current;
    if (!windowed || !pane) return;
    const measure = () => setPage(Math.floor(pane.scrollLeft / size));
    measure();
    pane.addEventListener("scroll", measure, { passive: true });
    return () => pane.removeEventListener("scroll", measure);
  }, [paneRef, size, windowed, ticks]);

  // Keep one page of slack on either side of the visible dates. The final
  // day can extend beyond the chart SVG, so it must always set scrollWidth.
  const visible = windowed ? ticks.filter((tick, i) => i === ticks.length - 1 ||
    (tick.x + tick.w > (page - 1) * size && tick.x < (page + 3) * size)) : ticks;
  return visible.map(m => (
    <div
      key={m.key} data-gantt-tick={m.key}
      style={{ position: "absolute", left: m.x, width: m.w }}
      className={
        (tier === "day" ? "text-center " : "text-left pl-1 border-l border-slate-200 ") +
        "leading-tight overflow-hidden whitespace-nowrap " +
        (m.muted ? "text-red-400" : "")
      }
    >
      <div>{minorLabel(m)}</div>
      {m.weekday != null && <div>{minorSubLabel(m)}</div>}
    </div>
  ));
}

const EMPTY_ISSUES_BY_TASK = new Map();
// 依存関係の矛盾があるガントバーの枠線色（error: 循環参照・存在しない先行、warning: 日程の矛盾）。
// 塗り色（通常/クリティカル/マイルストーン）は変えず、破線の枠線で区別する。
const ISSUE_OUTLINE_COLOR = { error: "#DC2626", warning: "#EA580C" };
function issueSeverityOf(issues) {
  if (!issues || !issues.length) return null;
  return issues.some(i => i.severity === "error") ? "error" : "warning";
}

export const WBSGanttView = React.forwardRef(function WBSGanttView({
  tasks, setTasks, editTasks, onCommitTaskEdit, resources, sprints, cal, schedule, projectEnd, todayISO, selectedId, setSelectedId,
  collapsed, setCollapsed, dayWidth, setDayWidth, requestConfirm,
  colWidths, setColWidths,
  versions, versionNames, baselineVersionId, setBaselineVersionId,
  autoScheduleHighlightIds, taskContextRevision, projectRevision, clipboard, setClipboard,
  dependencyIssuesByTask,
  revealTaskRequest,
  onRevealTaskHandled,
  onSaveVersion,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onNotify,
}, ref) {
  const { t: tr, format, fmtDate, fmtDateCompact, fmtMonthDay } = useI18n();
  const flat = useMemo(() => buildFlatList(tasks, collapsed), [tasks, collapsed]);
  // WBS表の列幅合計（左ペインの実表示幅）。列幅を変更するとここも連動して再計算される。
  const wbsTotalWidth = useMemo(() => Object.values(colWidths).reduce((a, b) => a + b, 0), [colWidths]);
  // 稲妻線（進捗線）の表示切り替え。予定日程（schedStart/schedFinish）自体は進捗率によって変えず、
  // 各行の「予定期間のうち進捗率ぶんの位置」を結んだ線として表示のみに反映する。
  const [showInazuma, setShowInazuma] = useState(true);
  // クリティカルパスの強調表示（WBS表の赤文字・ガントバー・依存線の赤色）の表示切り替え。
  const [showCritical, setShowCritical] = useState(true);
  // 進捗基準日の手動指定（稲妻線・今日の縦線の基準）。null のときは「本日」を意味し、
  // 実効値は下で todayISO から導出する（日付を固定値で持たないので日跨ぎでもズレない）。
  const [baseDateOverride, setBaseDateOverride] = useState(null);

  // 基準行・ガント・PNGで同じ照合結果を参照する。旧版のWBS番号は不要。
  const baselineVersion = useMemo(() => versions.find(v => v.id === baselineVersionId) || null, [versions, baselineVersionId]);
  const comparison = useMemo(() => baselineVersion ? compareVersion(baselineVersion, schedule) : null, [baselineVersion, schedule]);
  const compareOn = !!comparison;
  const baselineName = baselineVersion && (versionNames?.get(baselineVersion.id) ?? baselineVersion.name);
  function baselineLabel(match) {
    if (!match) return tr("wbs.compare.notInBaseline");
    return match.partial ? tr("wbs.compare.partial", { name: baselineName, count: match.occurrences.size }) : baselineName;
  }
  function finishDifference(days) {
    if (days === 0) return tr("wbs.compare.same");
    return tr(days > 0 ? "wbs.compare.later" : "wbs.compare.earlier", { days: Math.abs(days) });
  }
  function occurrenceComparison(task, occurrence) {
    const pair = comparison.rows.get(task.id)?.occurrences?.get(occurrence.occurrenceDate);
    if (!pair) return tr("wbs.compare.notInBaseline");
    return tr("wbs.compare.occurrence", {
      start: fmtDate(pair.saved.schedStart), finish: fmtDate(pair.saved.schedFinish), difference: finishDifference(pair.diffDays),
    }) + (pair.saved.skipped ? ` (${tr("recurrence.skipped")})` : "");
  }
  // 比較モード時は「現在行(ROW_H) + 基準行(ROW_H_BASE)」の対で1タスク分の高さになる。
  // 比較モードOFF時は従来どおり1タスク=ROW_Hのまま（既存の挙動を変えない）。
  const rowStride = compareOn ? ROW_H + ROW_H_BASE : ROW_H;
  // ヘッダーセルの右端をドラッグして列幅を調整する。ダブルクリックで既定幅に戻す。
  function startColResize(e, key) {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const baseWidth = colWidths[key];
    const min = MIN_WBS_COL_WIDTHS[key] || 24;
    startPointerDrag(e, {
      onMove: (ev) => {
        const next = Math.round(baseWidth + (ev.clientX - startX));
        setColWidths(prev => ({ ...prev, [key]: Math.max(min, next) }));
      },
    });
  }
  function resetColWidth(key) {
    setColWidths(prev => ({ ...prev, [key]: DEFAULT_WBS_COLS[key] }));
  }
  // 左（WBS表）・右（ガントチャート）ペインの境界。null の間は列幅の合計（wbsTotalWidth）に
  // 自動追従し、ドラッグすると以後は指定した幅に固定される（ダブルクリックで自動追従に戻す）。
  const [paneLeftWidth, setPaneLeftWidth] = useState(null);
  const dividerRef = useRef(null);
  const tableId = React.useId();
  const [paneRoom, setPaneRoom] = useState(null);
  // Cap only the rendered pane, keeping column sizes and the preferred split
  // intact across rotation. The divider stays reachable even with a hidden chart.
  const preferredLeftWidth = paneLeftWidth ?? wbsTotalWidth;
  const effectiveLeftWidth = Math.min(preferredLeftWidth, paneRoom ?? Infinity);
  const minPaneWidth = Math.min(160, paneRoom ?? Infinity);
  const maxPaneWidth = Math.min(1600, paneRoom ?? Infinity);
  function resizePane(width) {
    setPaneLeftWidth(Math.max(minPaneWidth, Math.min(maxPaneWidth, Math.round(width))));
  }
  function resizePaneByKey(e) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    switch (e.key) {
      case "ArrowLeft": resizePane(effectiveLeftWidth - 24); break;
      case "ArrowRight": resizePane(effectiveLeftWidth + 24); break;
      case "Home": resizePane(minPaneWidth); break;
      case "End": resizePane(maxPaneWidth); break;
      case "Enter": resetPaneWidth(); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  function startPaneResize(e) {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const baseWidth = leftRef.current?.offsetWidth ?? effectiveLeftWidth;
    startPointerDrag(e, {
      onMove: (ev) => {
        resizePane(baseWidth + ev.clientX - startX);
      },
    });
  }
  function resetPaneWidth() { setPaneLeftWidth(null); }
  const allFlat = useMemo(() => buildFlatList(tasks, new Set()), [tasks]);
  const idToNo = useMemo(() => Object.fromEntries(allFlat.map(t => [t.id, t.wbsNo])), [allFlat]);
  const noToId = useMemo(() => Object.fromEntries(allFlat.map(t => [t.wbsNo, t.id])), [allFlat]);
  // All dependency fields refer to this same map, including collapsed rows.
  // Share its value snapshot so editing one name doesn't serialize the whole WBS per row.
  const dependencyMappingKey = useMemo(() => JSON.stringify(noToId), [noToId]);
  // 行ごとの担当者名表示（バー・基準行）で resources.find() を毎回線形探索しないよう、事前にMap化しておく。
  const assigneeOptions = useMemo(() => resourceChoices(resources, tr), [resources, tr]);
  function assigneeLabel(id) { return assigneeOptions.get(id)?.short ?? tr("wbs.missingAssignment", { id }); }
  const resourceById = useMemo(() => new Map(resources.map(r => [r.id, r])), [resources]);
  const taskNameById = useMemo(() => {
    const names = new Map(tasks.map(task => [task.id, task.name]));
    function addOccurrence(occurrence, id) {
      if (!occurrence.seriesId || !occurrence.occurrenceDate) return;
      names.set(id, tr("recurrence.reservationName", { name: names.get(occurrence.seriesId) || tr("common.untitledTask"), date: occurrence.occurrenceDate }));
    }
    schedule.forEach((entry, id) => {
      addOccurrence(entry, id);
      (entry.occurrences || []).forEach(occurrence => addOccurrence(occurrence, occurrence.id));
    });
    return names;
  }, [tasks, schedule, tr]);
  const sprintOptions = useMemo(() => sprintChoices(sprints, tr), [sprints, tr]);
  // 依存関係の矛盾（App.jsx で detectDependencyIssues した結果をタスクIDで引けるようにしたもの）。
  const issuesByTask = dependencyIssuesByTask || EMPTY_ISSUES_BY_TASK;
  // 折りたたまれたグループの配下に隠れている矛盾（グループ行のアイコンで知らせる）。
  const hiddenIssuesByGroup = useMemo(() => {
    const out = new Map();
    if (!issuesByTask.size) return out;
    flat.forEach(t => {
      if (!t.hasChildren || !collapsed.has(t.id)) return;
      const own = new Set(issuesByTask.get(t.id) || []);
      const hidden = new Set();
      allDescendantIds(tasks, t.id).forEach(id => (issuesByTask.get(id) || []).forEach(issue => { if (!own.has(issue)) hidden.add(issue); }));
      if (hidden.size) out.set(t.id, [...hidden]);
    });
    return out;
  }, [flat, collapsed, tasks, issuesByTask]);
  // 末尾の「新規タスク追加」行（常にROW_H）の分だけ余分に確保し、左右ペインの高さを揃える。
  // 比較モード時は各タスクが rowStride（現在行+基準行）の高さを占有する。
  const bodyHeight = flat.length * rowStride + ROW_H;
  const [detailId, setDetailId] = useState(null);
  const [detailOccurrenceDate, setDetailOccurrenceDate] = useState(null);
  function openOccurrence(taskId, date) { hideBarTooltip(); setDetailOccurrenceDate(date); setDetailId(taskId); }
  const [linkDrag, setLinkDrag] = useState(null); // ガントチャート上でのドラッグによる依存関係作成
  // 通常タスクバー・マイルストーンのホバー時ツールチップ（サマリー・比較用基準バーは対象外）。
  // WBS表の「依存関係の矛盾」アイコンのホバー（kind: "issues"、矛盾の内容だけを表示）にも同じ仕組みを使う。
  // 0.1秒の表示ディレイでちらつきを防ぎ、離脱時は即座に消す。
  const [barTooltip, setBarTooltip] = useState(null); // { taskId, kind: "bar"|"issues", x, y }
  const barTooltipTimerRef = useRef(null);
  // ディレイ待ち中も含め、直近のポインタ位置を常に保持する（表示前に位置更新が捨てられないように）。
  const barTooltipPosRef = useRef({ x: 0, y: 0 });
  const barTooltipRef = useRef(null);
  function showBarTooltipAfterDelay(taskId, clientX, clientY, kind = "bar", occurrenceDate = null) {
    if (linkDrag || rowDrag) return; // リンク作成・行の並べ替えドラッグ中はポインタがバー上を横切りうるため出さない
    barTooltipPosRef.current = { x: clientX, y: clientY };
    if (barTooltipTimerRef.current) clearTimeout(barTooltipTimerRef.current);
    barTooltipTimerRef.current = setTimeout(() => {
      barTooltipTimerRef.current = null;
      setBarTooltip({ taskId, kind, occurrenceDate, x: barTooltipPosRef.current.x, y: barTooltipPosRef.current.y });
    }, 100);
  }
  function moveBarTooltip(taskId, clientX, clientY) {
    if (linkDrag || rowDrag) return;
    barTooltipPosRef.current = { x: clientX, y: clientY };
    setBarTooltip(prev => (prev && prev.taskId === taskId ? { ...prev, x: clientX, y: clientY } : prev));
  }
  function hideBarTooltip() {
    if (barTooltipTimerRef.current) { clearTimeout(barTooltipTimerRef.current); barTooltipTimerRef.current = null; }
    setBarTooltip(null);
  }
  // キーボード操作（Tab）でタスクバーにフォーカスしたときも、ホバーと同じツールチップを表示する。
  // フォーカス時のスクロール（画面外のバーを表示範囲に入れる）でスクロールハンドラに閉じられないよう、
  // スクロール後のフレームでバーの位置を測って表示する。マウスのクリックによるフォーカスでは出さない。
  function showBarTooltipOnFocus(e, taskId, occurrenceDate = null) {
    const el = e.currentTarget;
    let keyboardFocus = true;
    try { keyboardFocus = el.matches(":focus-visible"); } catch (err) { /* :focus-visible 非対応環境では常に表示 */ }
    if (!keyboardFocus || linkDrag || rowDrag) return;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (document.activeElement !== el) return;
      const r = el.getBoundingClientRect();
      setBarTooltip({ taskId, kind: "bar", occurrenceDate, x: r.left + Math.min(r.width, 24), y: r.top + ROW_H / 2 });
    }));
  }
  useEffect(() => () => { if (barTooltipTimerRef.current) clearTimeout(barTooltipTimerRef.current); }, []);
  // 実際にレンダリングされたツールチップのサイズを測ってから位置を確定する（内容量に応じて高さ・幅が変わるため、
  // 固定値での画面端クランプでは長い内容のときにはみ出すことがある）。
  useLayoutEffect(() => {
    if (!barTooltip || !barTooltipRef.current) return;
    const el = barTooltipRef.current;
    const margin = 8;
    const rect = el.getBoundingClientRect();
    const left = Math.min(barTooltip.x + 14, Math.max(margin, window.innerWidth - rect.width - margin));
    const top = Math.min(barTooltip.y + 14, Math.max(margin, window.innerHeight - rect.height - margin));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [barTooltip]);
  // 依存関係リンクドラッグ中はバーの上をポインタが横切るため、ツールチップを出さない（行ドラッグ用のガードは rowDrag 宣言後に別途設置）。
  useEffect(() => { if (linkDrag) hideBarTooltip(); }, [linkDrag]);
  // 非割当日（稼働上限により割当のない稼働日）の理由の表示文言。週次・月次上限は「上限に達したため割当なし」と
  // 表し、特定の曜日に休んでいるように読める表現は避ける（早い日から割り当てた計画上の割当にすぎないため）。
  function idleReasonLabel(seg, resource) {
    if (seg.reason === "weekly") return tr("gantt.idle.weekly", { value: String(resource?.weeklyCapacity ?? "-") });
    if (seg.reason === "monthly") return tr("gantt.idle.monthly", { value: String(resource?.monthlyCapacity ?? "-") });
    const names = seg.taskIds.map(id => tr("gantt.idle.taskName", { name: taskNameById.get(id) || id }));
    const shown = names.length > 2
      ? tr("gantt.idle.namesAndMore", { names: names.slice(0, 2).join(tr("gantt.idle.nameSeparator")), count: names.length - 2 })
      : names.join(tr("gantt.idle.nameSeparator"));
    return tr("gantt.idle.daily", { names: shown, value: DAILY_CAPACITY });
  }
  // 日別割当（schedule の allocation）の要約。非割当の区間は多くても3区間まで表示する。
  function allocationTooltipLines(t, allocation) {
    if (!allocation) return [];
    const lines = [];
    const resource = resourceById.get(t.assigneeId);
    if (allocation.idle.length > 0) {
      lines.push(tr("gantt.tooltip.idleDays", { idle: allocation.idle.length, allocated: allocation.alloc.length }));
      const segs = idleSegments(allocation.idle, allocation.alloc);
      const bullet = tr("common.bullet");
      segs.slice(0, 3).forEach(seg => {
        const range = seg.start === seg.end
          ? fmtMonthDay(seg.start)
          : tr("gantt.tooltip.range", { start: fmtMonthDay(seg.start), end: fmtMonthDay(seg.end) });
        lines.push(`${bullet}${range} ${idleReasonLabel(seg, resource)}`);
      });
      if (segs.length > 3) lines.push(`${bullet}${tr("gantt.tooltip.moreSegments", { count: segs.length - 3 })}`);
    }
    const partial = allocation.alloc.filter(a => a.limitedBy);
    if (partial.length > 0) {
      const shown = partial.slice(0, 3)
        .map(a => tr("gantt.tooltip.partialDay", { date: fmtMonthDay(a.date), load: String(displayAllocationDays(a.load)) }))
        .join(tr("common.listSeparator"));
      lines.push(partial.length > 3
        ? tr("gantt.tooltip.partialMore", { days: shown, count: partial.length - 3 })
        : tr("gantt.tooltip.partial", { days: shown }));
    }
    if (allocation.overCapacity) lines.push(tr("gantt.tooltip.overCapacity"));
    return lines;
  }
  // バー本体のホバー情報（開始日・期日・担当者・進捗率等）を、TaskDetailModalの要約としてテキスト化する。
  function buildBarTooltipLines(t, s) {
    const lines = [`${t.wbsNo ? `${t.wbsNo} ` : ""}${t.name}`];
    if (s.occurrenceDate) {
      lines.push(tr("recurrence.occurrenceIdentity", { date: s.occurrenceDate }));
      lines.push(tr(s.skipped ? "recurrence.skipped" : t.occurrenceOverrides?.[s.occurrenceDate] ? "recurrence.overridden" : "recurrence.scheduled"));
      lines.push(tr("recurrence.fixedDatesNote"));
      if (compareOn) lines.push(occurrenceComparison(t, s));
    }
    lines.push(tr("gantt.tooltip.period", { start: fmtDate(s.schedStart), finish: fmtDate(s.schedFinish) }));
    if (t.milestone) {
      lines.push(t.milestoneMode === "fixed" ? tr("gantt.tooltip.fixedMilestone", { date: fmtDate(t.fixedDate) }) : tr("gantt.tooltip.flexibleMilestone"));
      if (t.progress > 0 && t.progress < 100) lines.push(tr("common.partialProgress", { progress: String(t.progress) }));
      else lines.push((t.progress || 0) >= 100 ? tr("taskDetail.completed") : tr("common.notDone"));
      if (t.assigneeId) lines.push(tr("gantt.tooltip.assignee", { name: assigneeLabel(t.assigneeId) }));
    } else {
      if (s.skipped) lines.push(tr("recurrence.skippedTooltip"));
      else lines.push(tr("gantt.tooltip.effortProgress", { duration: String(t.duration ?? 0), progress: Math.max(0, Math.min(100, s.occurrenceDate ? s.progress || 0 : t.progress || 0)) }));
      if (t.assigneeId) lines.push(tr("gantt.tooltip.assignee", { name: assigneeLabel(t.assigneeId) }));
      lines.push(...allocationTooltipLines(t, s.allocation));
      if (nonWorkdaySegments(cal, s.schedStart, s.schedFinish).length > 0) lines.push(tr("gantt.tooltip.includesNonWorkdays"));
    }
    if (t.sprintIds && t.sprintIds.length > 0) {
      lines.push(tr("gantt.tooltip.sprints", { names: t.sprintIds.map(id => sprintOptions.get(id)?.label ?? tr("wbs.missingAssignment", { id })).filter(Boolean).join(tr("gantt.tooltip.sprintSeparator")) }));
    }
    lines.push(tr(s.critical ? "gantt.tooltip.floatCritical" : "gantt.tooltip.float", { days: String(s.float) }));
    return lines;
  }

  const leftRef = useRef(null);
  const rightRef = useRef(null);
  const syncing = useRef(false);

  const rowInputRefs = useRef(new Map());
  const cellRefs = useRef(new Map());
  const activeSelectionRef = useRef(null); // { kind: "cell", taskId, column } | { kind: "row", taskId }
  const bgSvgRef = useRef(null);
  const barsSvgRef = useRef(null);
  const pendingFocusIdRef = useRef(null);
  const composingRef = useRef(false);
  function isComposingEvent(e) {
    return composingRef.current || e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229;
  }
  function cellKey(taskId, column) { return `${taskId}:${column}`; }
  function cellRefCallback(taskId, column, secondaryMap) {
    return el => {
      const key = cellKey(taskId, column);
      if (el) cellRefs.current.set(key, el); else cellRefs.current.delete(key);
      if (secondaryMap) {
        if (el) secondaryMap.current.set(taskId, el); else secondaryMap.current.delete(taskId);
      }
    };
  }
  function activateCell(taskId, column) {
    activeSelectionRef.current = { kind: "cell", taskId, column };
    setSelectedId(taskId);
  }
  // The WBS is a div-based grid. Expose the current row and field to keyboard users
  // without recalculating the column translations for every task.
  const cellLabels = {
    name: tr("wbs.columns.name"),
    startDate: tr("taskDetail.startDate"),
    duration: tr("taskDetail.duration"),
    assignee: tr("taskDetail.assignee"),
    sprint: tr("wbs.columns.sprint"),
    progress: tr("wbs.row.progressTitle"),
    predecessors: tr("wbs.row.predecessors"),
    dueDate: tr("taskDetail.dueDate"),
    milestoneMode: tr("wbs.row.milestoneMode"),
    completed: tr("taskDetail.completed"),
    averageProgress: tr("wbs.row.averageProgress"),
  };
  function cellInputProps(taskId, column, label = cellLabels[column]) {
    return {
      "aria-label": `WBS ${idToNo[taskId]} ${label}`,
      "data-wbs-cell": cellKey(taskId, column),
      "data-wbs-task-id": taskId,
      "data-wbs-column": column,
      onFocus: () => activateCell(taskId, column),
    };
  }
  function focusGridCell(taskId, column) {
    const el = cellRefs.current.get(cellKey(taskId, column));
    if (!el) return false;
    activateCell(taskId, column);
    el.focus();
    try {
      if (typeof el.select === "function" && el.tagName === "INPUT" && !["date", "checkbox"].includes(el.type)) el.select();
    } catch (err) { /* 選択範囲を持たないinputでは何もしない */ }
    el.scrollIntoView && el.scrollIntoView({ block: "nearest", inline: "nearest" });
    return true;
  }
  function moveGridFocus(taskId, column, direction) {
    const rowIndex = flat.findIndex(t => t.id === taskId);
    if (rowIndex === -1) return false;
    if (direction === "up" || direction === "down") {
      const step = direction === "up" ? -1 : 1;
      for (let i = rowIndex + step; i >= 0 && i < flat.length; i += step) {
        if (focusGridCell(flat[i].id, column)) return true;
      }
      if (direction === "down" && column === "name" && newTaskInputRef.current) {
        newTaskInputRef.current.focus();
        return true;
      }
      return false;
    }
    const columnIndex = WBS_EDITABLE_COLUMNS.indexOf(column);
    const step = direction === "left" ? -1 : 1;
    for (let i = columnIndex + step; i >= 0 && i < WBS_EDITABLE_COLUMNS.length; i += step) {
      if (focusGridCell(taskId, WBS_EDITABLE_COLUMNS[i])) return true;
    }
    return false;
  }
  function textCaretAllowsMove(e, direction) {
    const el = e.currentTarget;
    if (el.tagName !== "INPUT" || !["text", "search", "url", "tel", "email", "password"].includes(el.type)) return true;
    if (typeof el.selectionStart !== "number" || typeof el.selectionEnd !== "number") return true;
    if (el.selectionStart !== el.selectionEnd) return false;
    return direction === "left" ? el.selectionStart === 0 : el.selectionEnd === el.value.length;
  }
  // ↑↓は同じ列、←→は同じ行の隣接する編集可能セルへ移動する。
  // テキスト欄の←→は入力中のキャレット移動を優先し、先頭・末尾でのみセルをまたぐ。
  function handleGridCellKeyDown(e, taskId, column) {
    if (isComposingEvent(e)) return false;
    if (e.key === "Enter" && column !== "name" && e.currentTarget.tagName === "INPUT") {
      e.preventDefault();
      e.currentTarget.blur(); // DepInput also parses its text here.
      return true;
    }
    const directions = { ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right" };
    const direction = directions[e.key];
    if (!direction) return false;
    if ((direction === "left" || direction === "right") && !textCaretAllowsMove(e, direction)) return false;
    if (!moveGridFocus(taskId, column, direction)) return false;
    e.preventDefault();
    return true;
  }
  // Enterキーで新規タスクを作成した直後、その行の名前欄にフォーカスを移す
  // （addTask後の再レンダリングでrowInputRefsにDOMが登録されるのを待つ必要があるため、tasks変更後にeffectで処理する）。
  useEffect(() => {
    const id = pendingFocusIdRef.current;
    if (!id) return;
    const el = rowInputRefs.current.get(id);
    if (el) {
      el.focus();
      try { el.setSelectionRange(el.value.length, el.value.length); } catch (err) { /* no-op */ }
      el.scrollIntoView && el.scrollIntoView({ block: "nearest" });
      pendingFocusIdRef.current = null;
    }
  }, [tasks]);
  // ヘッダーの「依存関係の矛盾」一覧から選んだタスクの行までスクロールする。祖先グループの展開
  // （App 側で collapsed を更新）が反映された後の描画で行を探すため、flat の変化でも再試行する。
  const handledRevealSeqRef = useRef(0);
  useEffect(() => {
    if (!revealTaskRequest || revealTaskRequest.seq === handledRevealSeqRef.current || !leftRef.current) return;
    const el = [...leftRef.current.querySelectorAll("[data-wbs-row-id]")]
      .find(node => node.getAttribute("data-wbs-row-id") === revealTaskRequest.taskId);
    if (!el) return;
    handledRevealSeqRef.current = revealTaskRequest.seq;
    el.scrollIntoView && el.scrollIntoView({ block: "center", inline: "nearest" });
    onRevealTaskHandled && onRevealTaskHandled();
  }, [revealTaskRequest, flat]);
  // 折りたたんだ子孫を貼り付け・削除の対象に残さない。選択を解除してもコピー内容は保持する。
  useLayoutEffect(() => {
    if (selectedId && !flat.some(task => task.id === selectedId)) {
      activeSelectionRef.current = null;
      setSelectedId(null);
    }
  }, [flat, selectedId, setSelectedId]);

  // 右ペイン（ガントのスクロール外枠）の表示幅。日付軸を「画面の描画領域いっぱい」まで
  // 伸ばすために使う。ウィンドウリサイズ・ペイン境界ドラッグ・左ペイン幅変更など、
  // 発火源を問わず ResizeObserver で拾える（chartWidth 側には依存しないのでループしない）。
  const [viewportWidth, setViewportWidth] = useState(0);
  useLayoutEffect(() => {
    const el = rightRef.current;
    const divider = dividerRef.current;
    if (!el || !divider) return;
    const row = divider.parentElement;
    const measure = () => {
      setPaneRoom(Math.max(0, row.clientWidth - divider.offsetWidth));
      setViewportWidth(el.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    ro.observe(row);
    ro.observe(divider);
    ro.observe(el);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, []);

  const onScrollLeft = () => {
    hideBarTooltip();
    if (syncing.current) return;
    syncing.current = true;
    rightRef.current.scrollTop = leftRef.current.scrollTop;
    syncing.current = false;
  };
  const onScrollRight = () => {
    hideBarTooltip();
    if (syncing.current) return;
    syncing.current = true;
    leftRef.current.scrollTop = rightRef.current.scrollTop;
    syncing.current = false;
  };

  // ガントチャートのバー右端のハンドルをドラッグして依存関係(FS)を作成する。
  // ネットワーク図のノードドラッグと同じくポインタキャプチャ＋windowフォールバックで、
  // ポインタがウィンドウ外に出てもドラッグ状態が残留しないようにする。
  function startLinkDrag(e, fromId, startX, startY) {
    e.stopPropagation();
    e.preventDefault();
    const p0 = svgPointFromRef(barsSvgRef, e);
    setLinkDrag({ fromId, x1: startX, y1: startY, x2: p0.x, y2: p0.y });
    startPointerDrag(e, {
      onMove: (ev) => {
        const p = svgPointFromRef(barsSvgRef, ev);
        setLinkDrag(prev => (prev ? { ...prev, x2: p.x, y2: p.y } : prev));
      },
      onEnd: (ev) => {
        const p = svgPointFromRef(barsSvgRef, ev);
        const rowIndex = Math.floor(p.y / rowStride);
        const targetTask = flat[rowIndex];
        if (targetTask && !targetTask.hasChildren && targetTask.id !== fromId) {
          setTasks(prev => prev.map(t => {
            if (t.id !== targetTask.id) return t;
            const already = (t.predecessors || []).some(d => d.id === fromId && !d.occurrenceDate);
            if (already) return t; // 既存の依存関係と重複させない
            return { ...t, predecessors: [...(t.predecessors || []), { id: fromId, type: "FS", lag: 0 }] };
          }));
        }
        setLinkDrag(null);
      },
      onCancel: () => setLinkDrag(null),
    });
  }

  // ↑↓キーによるタスク間移動（前後の行へフォーカス移動）。
  function selectAndFocusRow(id) {
    setSelectedId(id);
    const el = rowInputRefs.current.get(id);
    if (el) {
      el.focus();
      try { el.setSelectionRange(el.value.length, el.value.length); } catch (err) { /* no-op */ }
      el.scrollIntoView && el.scrollIntoView({ block: "nearest" });
    }
  }
  function moveSelection(fromId, dir) {
    const idx = flat.findIndex(t => t.id === fromId);
    if (idx === -1) return;
    if (dir === "up") {
      if (idx > 0) selectAndFocusRow(flat[idx - 1].id);
    } else if (dir === "down") {
      if (idx < flat.length - 1) selectAndFocusRow(flat[idx + 1].id);
      else newTaskInputRef.current && newTaskInputRef.current.focus(); // 最終行の次は新規タスク追加欄へ
    }
  }

  function safeTaskPatch(id, patch) {
    const task = tasks.find(t => t.id === id);
    const next = { ...task, ...patch };
    if (patch.parentId && isRecurringTask(tasks.find(t => t.id === patch.parentId))) {
      onNotify?.(tr("recurrence.cannotConvert")); return false;
    }
    if (isRecurringTask(next) && next.duration > MAX_RECURRENCE_SPAN_DAYS) { onNotify?.(tr("recurrence.errors.spanInvalid")); return false; }
    if (isRecurringTask(next) && (next.milestone || !isISODate(next.startDate) || tasks.some(t => t.parentId === id))) {
      onNotify?.(tr("recurrence.cannotConvert")); return false;
    }
    return true;
  }
  function updateTask(id, patch) {
    if (!safeTaskPatch(id, patch)) return;
    setTasks(prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)));
  }
  function editTask(id, column, patch) {
    if (!safeTaskPatch(id, patch)) return;
    editTasks(cellKey(id, column), prev => prev.map(t => (t.id === id ? { ...t, ...patch } : t)));
  }

  const WBS_CLIPBOARD_TYPE = "application/x-project-scheduler-wbs";
  function clipboardContextFor(taskId) {
    return {
      resources, sprints, idToNo, noToId, schedule, t: tr,
      hasChildren: !!flat.find(t => t.id === taskId)?.hasChildren,
    };
  }
  function currentClipboardSelection() {
    const active = activeSelectionRef.current;
    if (active && active.taskId === selectedId) return active;
    return selectedId ? { kind: "row", taskId: selectedId } : null;
  }
  function makeClipboardPayload(selection) {
    if (!selection) return null;
    const task = tasks.find(t => t.id === selection.taskId);
    if (!task) return null;
    const context = clipboardContextFor(task.id);
    if (selection.kind === "cell") {
      const text = taskCellText(task, selection.column, context);
      const reference = taskCellReference(task, selection.column);
      return { kind: "cell", column: selection.column, text, ...(reference ? { copyId: uid("cell"), reference } : {}) };
    }
    const row = { task: taskRowSnapshot(task, context), hasChildren: context.hasChildren };
    const payload = { kind: "row", text: taskRowText(task, context) };
    // A display number or a name may refer to a different task, resource or
    // sprint after editing. Keep the original IDs in this plan, like a cell copy.
    if (row.task.predecessors.length || row.task.assigneeId || row.task.sprintIds?.length) {
      return { ...payload, copyId: uid("row"), reference: row };
    }
    return { ...payload, ...row };
  }
  function hasSelectedInputText(target) {
    return target?.tagName === "INPUT" && typeof target.selectionStart === "number" &&
      target.selectionStart !== target.selectionEnd;
  }
  function writeClipboardData(data, payload) {
    data.setData("text/plain", payload.text);
    // 参照の実体はメモリ内だけに置き、ブラウザにはコピーの識別子を渡す。
    const { reference, ...publicPayload } = payload;
    try {
      data.setData(WBS_CLIPBOARD_TYPE, JSON.stringify(publicPayload));
      return Array.from(data.types).includes(WBS_CLIPBOARD_TYPE);
    } catch { return false; }
  }
  function notifyCopied(payload, typed) {
    if (payload.reference && !typed) onNotify?.(tr("wbs.toast.referenceTextOnly"));
    else onNotify?.(payload.kind === "row" ? tr("wbs.toast.rowCopied") : tr("wbs.toast.cellCopied"));
  }
  function handleClipboardCopy(e) {
    // 入力欄内で文字列を部分選択している場合は、ブラウザ標準のテキストコピーを優先する。
    if (hasSelectedInputText(e.target)) return;
    const payload = makeClipboardPayload(currentClipboardSelection());
    if (!payload || !e.clipboardData) return;
    e.preventDefault();
    const typed = writeClipboardData(e.clipboardData, payload);
    setClipboard({ ...payload, textOnly: !typed });
    notifyCopied(payload, typed);
  }
  // ClipboardItem の web custom format は貼り付けイベントの独自形式と互換でない。
  // 参照を含むセルと行は、ボタン操作中の copy イベントに Ctrl+C と同じ形式を書き込む。
  function copyReference(payload) {
    let typed = false;
    function onCopy(event) {
      event.preventDefault();
      event.stopPropagation();
      if (event.clipboardData) typed = writeClipboardData(event.clipboardData, payload);
    }
    document.addEventListener("copy", onCopy, true);
    try { return document.execCommand("copy") && typed; }
    catch { return false; }
    finally { document.removeEventListener("copy", onCopy, true); }
  }
  function payloadFromPasteEvent(e) {
    const custom = e.clipboardData?.getData(WBS_CLIPBOARD_TYPE);
    if (custom) {
      try {
        const payload = JSON.parse(custom);
        if (payload?.kind === "row" || (payload?.kind === "cell" && typeof payload.text === "string")) return payload;
      } catch { /* text/plainへフォールバック */ }
    }
    // getData returns "" for both missing text (e.g. a screenshot) and an explicitly empty cell.
    if (!Array.from(e.clipboardData?.types || []).includes("text/plain")) return null;
    const text = e.clipboardData.getData("text/plain");
    // Keep the existing same-text fallback for row copies only when the
    // browser could not store the identifier in the first place.
    if (clipboard?.text === text && (!clipboard.reference || (clipboard.kind === "row" && clipboard.textOnly))) return clipboard;
    return { kind: "text", text };
  }
  function resolveReference(payload, target) {
    const copied = clipboard;
    const patch = copied?.kind === "cell" && copied.reference && copied.copyId === payload.copyId && copied.column === payload.column
      ? copiedReferencePatch(target, copied.reference, clipboardContextFor(target.id))
      : null;
    if (!patch) onNotify?.(tr("wbs.toast.referenceUnavailable"));
    return patch;
  }
  function resolveCopiedRow(payload, target, context) {
    // A replacement or restore clears the local copy. Never bind its IDs to
    // an unrelated plan, even if that plan happens to use the same IDs.
    const source = payload.copyId
      ? (clipboard?.kind === "row" && clipboard.copyId === payload.copyId ? clipboard.reference : null)
      : payload;
    const patch = source && copiedTaskRowPatch(source.task, target, context.hasChildren, source.hasChildren);
    if (patch && copiedReferencesAvailable(target, patch, context)) return patch;
    onNotify?.(tr("wbs.toast.referenceUnavailable"));
    return null;
  }
  function canPasteTaskPatch(target, patch) {
    if (isRecurringTask(target) && ((Object.hasOwn(patch, "startDate") && patch.startDate !== target.startDate) || patch.milestone)) {
      onNotify?.(tr("recurrence.cannotPaste"));
      return false;
    }
    return safeTaskPatch(target.id, patch);
  }
  function notifyPasteRejection(error) {
    if (!error) return false;
    const key = {
      "self-reference": "wbs.toast.referenceUnavailable",
      "ambiguous-reference": "wbs.toast.ambiguousReference",
      "protected-recurrence": "recurrence.cannotPaste",
    }[error];
    onNotify?.(tr(key || "wbs.toast.nothingToPaste"));
    return true;
  }
  // Ctrl+V は入力欄のカーソル位置と確定前の下書きを保ち、番号だけを現在のWBSに合わせる。
  function dependencyPasteText(e, target) {
    // 外部テキストや入力欄の部分コピーは、同じ文字列でもブラウザ標準の編集に任せる。
    const payload = payloadFromPasteEvent(e);
    if (!payload) return null;
    // Check references, series dates and span limits before DepInput clears
    // its draft. A rejected row must not change even an uncommitted field.
    if (payload.kind === "row") {
      const patch = resolveCopiedRow(payload, target, clipboardContextFor(target.id));
      return patch && canPasteTaskPatch(target, patch) ? undefined : null;
    }
    // 行全体を拒否するTSVも、DepInputが入力途中の値やエラーを消す前に止める。
    if (payload.text.includes("\t")) {
      const { error } = taskRowPatch(target, payload.text, clipboardContextFor(target.id));
      if (notifyPasteRejection(error)) return null;
    }
    if (!e.clipboardData?.getData(WBS_CLIPBOARD_TYPE)) return undefined;
    if (payload?.kind !== "cell" || !payload.copyId || payload.column !== "predecessors") return undefined;
    const input = e.currentTarget;
    const before = input.value.slice(0, input.selectionStart).trimEnd();
    const after = input.value.slice(input.selectionEnd).trimStart();
    if ((before && !before.endsWith(",")) || (after && !after.startsWith(","))) {
      onNotify?.(tr("wbs.toast.referenceUnavailable"));
      return null;
    }
    const patch = resolveReference(payload, target);
    return patch ? taskCellText(patch, "predecessors", { idToNo }) : null;
  }
  // Return whether the app consumed the paste, including an intentional protected rejection.
  function applyClipboardPayload(payload, selection) {
    if (!payload || !selection) return false;
    const target = tasks.find(t => t.id === selection.taskId);
    if (!target) return false;
    const context = clipboardContextFor(target.id);
    let patch = {};
    let errors = [];
    let error;

    if (payload.kind === "row") {
      patch = resolveCopiedRow(payload, target, context);
      if (!patch) return true;
    } else if (payload.kind === "cell" && payload.copyId && (selection.kind === "row" || selection.column === payload.column)) {
      patch = resolveReference(payload, target);
      if (!patch) return true;
    } else if (payload.kind === "cell" && selection.kind === "row") {
      const parsed = taskCellPatch(target, payload.column, payload.text, context);
      if (!parsed.ok) errors.push(payload.column);
      patch = parsed.patch;
      error = parsed.error;
    } else if (selection.kind === "row" || String(payload.text).includes("\t")) {
      const parsed = taskRowPatch(target, payload.text, context);
      patch = parsed.patch;
      errors = parsed.errors;
      error = parsed.error;
    } else {
      const column = selection.kind === "cell" ? selection.column : payload.column;
      const parsed = taskCellPatch(target, column, payload.text, context);
      if (!parsed.ok) errors.push(column);
      patch = parsed.patch;
      error = parsed.error;
    }
    if (notifyPasteRejection(error)) return true;
    if (!Object.keys(patch).length) {
      // Native number inputs would otherwise insert the rejected value and fire onChange.
      onNotify?.(tr("wbs.toast.nothingToPaste"));
      return true;
    }
    if (!canPasteTaskPatch(target, patch)) return true;
    updateTask(target.id, patch);
    if (errors.length) onNotify?.(tr("wbs.toast.pastedPartially"));
    else onNotify?.(payload.kind === "row" || selection.kind === "row" ? tr("wbs.toast.rowPasted") : tr("wbs.toast.cellPasted"));
    return true;
  }
  function handleClipboardPaste(e) {
    const selection = currentClipboardSelection();
    if (!selection) return;
    const payload = payloadFromPasteEvent(e);
    if (!payload) {
      e.preventDefault();
      onNotify?.(tr("wbs.toast.nothingToPaste"));
      return;
    }
    if (applyClipboardPayload(payload, selection)) e.preventDefault();
  }
  async function copySelection() {
    const payload = makeClipboardPayload(currentClipboardSelection());
    if (!payload) return;
    const typed = payload.reference && copyReference(payload);
    setClipboard({ ...payload, textOnly: !typed });
    try {
      if (!typed) await copyTextToClipboard(payload.text);
      notifyCopied(payload, typed);
    } catch (err) {
      onNotify?.(tr("toast.copyFailed"));
    }
  }
  function pasteSelection() {
    if (!clipboard) return;
    applyClipboardPayload(clipboard, currentClipboardSelection());
  }
  // ドラッグ&ドロップによる行の入れ替え。order/parentId のみを変更し、predecessors（依存関係）は
  // タスクIDで参照されているため一切変更しない＝どの位置に移動しても依存関係は自動的に維持される。
  const [rowDrag, setRowDrag] = useState(null); // { dragId, drop }
  // 行ドラッグ中はバーの上をポインタが横切りうるため、ツールチップを出さない。
  useEffect(() => { if (rowDrag) hideBarTooltip(); }, [rowDrag]);

  function reorderTask(dragId, { targetParentId, siblingInsertPos }) {
    const siblings = tasks.filter(t => t.parentId === targetParentId && t.id !== dragId).sort((a, b) => a.order - b.order);
    const newSiblingIds = siblings.map(s => s.id);
    newSiblingIds.splice(siblingInsertPos, 0, dragId);
    const orderById = new Map(newSiblingIds.map((id, index) => [id, index]));
    setTasks(prev => prev.map(t => {
      const order = orderById.get(t.id);
      if (order == null) return t;
      return t.id === dragId ? { ...t, parentId: targetParentId, order } : { ...t, order };
    }));
  }

  function startRowDrag(e, dragId) {
    if (e.button !== 0 || !e.isPrimary) return;
    e.stopPropagation();
    e.preventDefault();

    function dropAt(clientY) {
      const pane = leftRef.current;
      if (!pane) return null;
      const offset = clientY - pane.getBoundingClientRect().top + pane.scrollTop - GANTT_HEADER_H;
      return resolveRowDrop(flat, dragId, offset / rowStride);
    }

    setRowDrag({ dragId, drop: null });
    startPointerDrag(e, {
      onMove: (ev) => {
        const drop = dropAt(ev.clientY);
        setRowDrag(prev => !prev || prev.drop?.insertIndex === drop?.insertIndex ? prev : { ...prev, drop });
      },
      onEnd: (ev) => {
        const drop = dropAt(ev.clientY);
        if (drop) reorderTask(dragId, drop);
        setRowDrag(null);
      },
      onCancel: () => setRowDrag(null),
    });
  }
  function toggleMilestone(id) {
    if (isRecurringTask(tasks.find(t => t.id === id))) { onNotify?.(tr("recurrence.cannotConvert")); return; }
    setTasks(prev => prev.map(t => {
      if (t.id !== id) return t;
      if (t.milestone) {
        // マイルストーン → 通常タスクへ（切り替え前の工数を保存していれば復元、なければ1人日）
        const restoredDuration = t.savedDuration > 0 ? t.savedDuration : 1;
        return { ...t, milestone: false, duration: restoredDuration, savedDuration: undefined };
      }
      // 通常タスク → マイルストーンへ（工数を退避し、以前の固定期日があれば復元）
      const today = toISO(new Date());
      return {
        ...t, milestone: true, duration: 0, savedDuration: t.duration,
        milestoneMode: t.milestoneMode || "flexible",
        fixedDate: t.fixedDate || t.startDate || today,
      };
    }));
  }

  function addTask(asMilestone) {
    const sel = flat.find(t => t.id === selectedId);
    const parentId = sel ? sel.parentId : null;
    const siblings = tasks.filter(t => t.parentId === parentId).sort((a, b) => a.order - b.order);
    const id = uid("t");
    const today = toISO(new Date());
    const newTask = {
      id, name: asMilestone ? tr("wbs.newMilestoneName") : tr("wbs.newTaskName"), parentId, order: 0,
      startDate: today, duration: asMilestone ? 0 : 1, assigneeId: null, progress: 0,
      milestone: !!asMilestone, milestoneMode: asMilestone ? "flexible" : undefined,
      fixedDate: asMilestone ? today : undefined, predecessors: [],
    };
    // 選択中のタスクがあれば、その直後（同じ階層の兄弟内）に挿入する。選択が無ければ末尾に追加。
    const selIndex = sel ? siblings.findIndex(s => s.id === sel.id) : -1;
    const insertAt = selIndex === -1 ? siblings.length : selIndex + 1;
    const newOrderIds = siblings.map(s => s.id);
    newOrderIds.splice(insertAt, 0, id);
    setTasks(prev => {
      const withNew = [...prev, newTask];
      return withNew.map(t => {
        const idx = newOrderIds.indexOf(t.id);
        return idx === -1 ? t : { ...t, order: idx };
      });
    });
    setSelectedId(id);
    return id;
  }
  // 常時表示の新規タスク行。ルート直下の末尾に追加し、入力欄はクリアして次の入力へ続けられる。
  const [newTaskName, setNewTaskName] = useState("");
  const newTaskInputRef = useRef(null);
  // Keep the viewport and status date, but never carry editing targets across plans.
  useLayoutEffect(() => {
    activeSelectionRef.current = null;
    pendingFocusIdRef.current = null;
    composingRef.current = false;
    setDetailId(null);
    setDetailOccurrenceDate(null);
    setNewTaskName("");
    setRowDrag(null);
    setLinkDrag(null);
    hideBarTooltip();
  }, [projectRevision]);
  function addQuickTask() {
    const name = newTaskName.trim();
    if (!name) return;
    const rootSiblings = tasks.filter(t => !t.parentId);
    const order = rootSiblings.length ? Math.max(...rootSiblings.map(s => s.order)) + 1 : 0;
    const id = uid("t");
    const today = toISO(new Date());
    const newTask = {
      id, name, parentId: null, order,
      startDate: today, duration: 1, assigneeId: null, progress: 0,
      milestone: false, predecessors: [],
    };
    setTasks(prev => [...prev, newTask]);
    setNewTaskName("");
    newTaskInputRef.current && newTaskInputRef.current.focus();
  }
  function deleteTask(explicitId) {
    const id = explicitId || selectedId;
    if (!id) return;
    const t = tasks.find(x => x.id === id);
    if (!t) return;
    const { removed, remaining, links, affected } = prepareTaskRemoval(tasks, id);
    const message = [tr("wbs.confirmDelete", { number: idToNo[id], name: t.name || tr("common.untitledTask") })];
    if (removed.size > 1) message.push(tr("wbs.deleteDescendants", { count: removed.size - 1 }));
    if (links) message.push(tr("wbs.deleteDependencies", { links, affected }));
    requestConfirm(message.join("\n\n"), () => {
      // A confirmation can only authorize the set of changes shown above.
      setTasks(prev => prev === tasks ? remaining : prev);
      if (removed.has(selectedId)) setSelectedId(null);
    }, tr("common.deleteConfirm"));
  }
  // id を明示指定できるようにする（Tabキー操作は選択状態の更新を待たずに対象行へ直接適用するため）
  function indentTask(explicitId) {
    const id = explicitId || selectedId;
    if (!id) return;
    const prevSibling = previousSibling(flat, id);
    if (!prevSibling) return;
    if (isRecurringTask(prevSibling)) { onNotify?.(tr("recurrence.cannotConvert")); return; }
    const newSiblings = tasks.filter(t => t.parentId === prevSibling.id);
    const order = newSiblings.length ? Math.max(...newSiblings.map(s => s.order)) + 1 : 0;
    updateTask(id, { parentId: prevSibling.id, order });
    setCollapsed(prev => { const n = new Set(prev); n.delete(prevSibling.id); return n; });
  }
  function outdentTask(explicitId) {
    const id = explicitId || selectedId;
    if (!id) return;
    const cur = flat.find(t => t.id === id);
    if (!cur || !cur.parentId) return;
    const parent = tasks.find(t => t.id === cur.parentId);
    const grandParentId = parent ? parent.parentId : null;
    const newSiblings = tasks.filter(t => t.parentId === grandParentId);
    const order = newSiblings.length ? Math.max(...newSiblings.map(s => s.order)) + 1 : 0;
    updateTask(id, { parentId: grandParentId, order });
  }

  // 進捗基準日の実効値。手動指定があればそれを、なければ本日を使う。
  const baseDateISO = baseDateOverride || todayISO;

  const { minDate, firstStart } = useMemo(() => {
    let m = comparison?.start || null;
    schedule.forEach(v => { if (v.schedStart && (!m || v.schedStart < m)) m = v.schedStart; });
    let start = m ? cal_addDaysISO(m, -3) : todayISO;
    // 基準日を範囲外に選んでも稲妻線・縦線が見切れないよう、チャート範囲へ含める。
    if (baseDateISO < start) start = baseDateISO;
    return { minDate: start, firstStart: m };
  }, [schedule, baseDateISO, todayISO, comparison]);
  // タスク内容から決まる本来の右端（プロジェクト終了 + 余白 + 基準日）。
  const contentMaxDate = useMemo(() => {
    let m = projectEnd || todayISO;
    if (comparison?.finish && comparison.finish > m) m = comparison.finish;
    let end = cal_addDaysISO(m, 7);
    if (baseDateISO > end) end = baseDateISO;
    return end;
  }, [projectEnd, baseDateISO, todayISO, comparison]);
  // 実際に日付軸・網掛け・グリッド・SVG を描画する右端。
  //  1) タスク名ラベルはバー右端の外側へ描くため、常に LABEL_MARGIN_PX ぶんの日数を足す。
  //  2) それでも右ペインの表示幅に届かない場合は、画面の描画領域いっぱいまで軸を伸ばす。
  const LABEL_MARGIN_PX = 160;
  const maxDate = useMemo(() => {
    let end = cal_addDaysISO(contentMaxDate, Math.ceil(LABEL_MARGIN_PX / dayWidth));
    if (viewportWidth > 0) {
      // floor で「表示幅を超えない最大の日数」に留め、余分な横スクロールバーを出さない。
      const viewEnd = cal_addDaysISO(minDate, Math.floor(viewportWidth / dayWidth));
      if (viewEnd > end) end = viewEnd;
    }
    return end;
  }, [contentMaxDate, minDate, viewportWidth, dayWidth]);
  const totalDays = Math.max(1, Math.round((parseISO(maxDate) - parseISO(minDate)) / 86400000));
  const chartWidth = totalDays * dayWidth;

  const xOf = useMemo(() => makeDateScale(minDate, dayWidth), [minDate, dayWidth]);

  // 未来の計画で初期表示も「表示範囲」のPNGも空になるのを防ぐ。
  // 日付軸には今日を残し、計画を開いたときだけ最初の作業に合わせる。
  // 手動の基準日、編集・ズーム後のスクロール位置は変えない。
  const positionedRevision = useRef(null);
  useLayoutEffect(() => {
    const pane = rightRef.current;
    if (!pane || !viewportWidth || positionedRevision.current === projectRevision) return;
    positionedRevision.current = projectRevision;
    if (baseDateOverride || !firstStart) return;
    const x = xOf(firstStart);
    const margin = Math.min(3 * dayWidth, Math.floor(viewportWidth / 4));
    pane.scrollLeft = x >= viewportWidth ? x - margin : 0;
  }, [projectRevision, viewportWidth, firstStart, baseDateOverride, xOf, dayWidth]);

  // 日付軸の表示粒度（day / week / month）。ズームアウトすると目盛りを週・月単位へ縮約する。
  const tier = axisTier(dayWidth);
  const axis = useMemo(
    () => buildTimeAxis({ minDate, maxDate, dayWidth, tier, cal }),
    [minDate, maxDate, dayWidth, tier, cal],
  );

  // 背景の網掛け（週末・祝日・稼働日指定）用の日別セル。month tier では日単位の網掛けをしないため生成しない。
  const dayCells = useMemo(() => {
    if (tier === "month") return [];
    const cells = [];
    // 稼働日指定（type: "workday"）の日付集合。土日・祝日でなくても、明示的に指定された日は淡色で示す。
    const forcedWorkdays = new Set(cal.exceptions.filter(e => e.type === "workday").map(e => e.date));
    let d = parseISO(minDate);
    const end = parseISO(maxDate);
    while (d <= end) {
      const iso = toISO(d);
      const weekend = isWeekend(d);
      const working = cal.isWorkdayStr(iso);
      cells.push({
        iso, x: xOf(iso),
        weekend: !working && weekend,
        // 名称未入力の休日指定は holidayName が空文字を返すため、null かどうかで判定する
        holiday: !working && cal.holidayName(iso) != null,
        // 稼働日指定で稼働扱いにした日（土日・祝日・休日指定を上書きした日を含む）
        workdayOverride: working && forcedWorkdays.has(iso),
      });
      d = new Date(d.getTime() + 86400000);
    }
    return cells;
  }, [minDate, maxDate, dayWidth, cal, tier]);

  // ガント上部に表示するスプリント帯（表示範囲外にはみ出す分はクリップする）。
  const sprintBands = useMemo(() => {
    return sprints
      .map(sp => {
        if (!sp.startDate || !sp.endDate) return null;
        const x1 = xOf(sp.startDate), x2 = xOf(sp.endDate) + dayWidth;
        const left = Math.max(0, x1), right = Math.min(chartWidth, x2);
        if (right <= left) return null;
        return { sprint: sp, x: left, w: right - left };
      })
      .filter(Boolean);
  }, [sprints, minDate, dayWidth, chartWidth]);

  // 日付軸の目盛りの表示。月名・曜日は表示中の言語で書式化する（lib の timeAxis は数字と曜日番号だけを返す）。
  function minorLabel(m) {
    return tier === "month" ? format.dateTime(parseISO(m.key), "month") : m.label;
  }
  function minorSubLabel(m) {
    return m.weekday != null ? format.dateTime(parseISO(m.key), "weekdayNarrow") : "";
  }
  function sprintBandLabel(sprint) {
    const name = sprintOptions.get(sprint.id)?.short ?? sprint.name;
    return sprint.theme ? tr("gantt.sprintBandLabel", { name, theme: sprint.theme }) : name;
  }

  // PNGコピー用に日付ヘッダー（スプリント帯・日付軸）をSVGネイティブ要素だけで組み立てる。
  // 画面上のヘッダーはTailwind CSSクラスのHTML要素で描画しているが、そちらをそのままPNG化に
  // 使うと（foreignObject経由になるため）Chromeがcanvasを「tainted」として扱いエクスポートを
  // 拒否してしまうため、見た目を再現する専用の断片をここで作る（src/dom/ganttPngExport.js 参照）。
  function buildHeaderSvgMarkup() {
    const bandH = 16, majorH = 20;
    let clipDefs = "";
    let clipSeq = 0;
    // 画面上のヘッダーは overflow-hidden / truncate でラベルを帯・目盛りの幅に収めているため、
    // PNG側もclipPathで同じ範囲にクリップし、はみ出したテキストが隣へ重ならないようにする。
    const clipRect = (x, y, w, h) => {
      const id = `png-hdr-clip-${clipSeq++}`;
      clipDefs += `<clipPath id="${id}"><rect x="${x}" y="${y}" width="${Math.max(0, w)}" height="${h}" /></clipPath>`;
      return id;
    };
    let s = `<rect x="0" y="0" width="${chartWidth}" height="${GANTT_HEADER_H}" fill="#F8FAFC" />`;
    sprintBands.forEach(({ sprint, x, w }) => {
      const c = sprintColorForId(sprint.id);
      const label = sprintBandLabel(sprint);
      const clipId = clipRect(x, 0, w, bandH);
      s += `<rect x="${x}" y="0" width="${w}" height="${bandH}" fill="${c.band}" />`;
      s += `<text clip-path="url(#${clipId})" x="${x + w / 2}" y="${bandH - 5}" font-size="9" font-weight="500" text-anchor="middle" fill="${c.text}">${escapeXmlText(label)}</text>`;
    });
    s += `<line x1="0" y1="${bandH}" x2="${chartWidth}" y2="${bandH}" stroke="#E2E8F0" />`;
    axis.major.forEach(b => {
      s += `<line x1="${b.x}" y1="${bandH}" x2="${b.x}" y2="${bandH + majorH}" stroke="#E2E8F0" />`;
      const clipId = clipRect(b.x, bandH, b.w, majorH);
      s += `<text clip-path="url(#${clipId})" x="${b.x + 4}" y="${bandH + majorH - 6}" font-size="10" fill="#64748B">${escapeXmlText(b.label)}</text>`;
    });
    s += `<line x1="0" y1="${bandH + majorH}" x2="${chartWidth}" y2="${bandH + majorH}" stroke="#E2E8F0" />`;
    axis.minor.forEach(m => {
      const color = m.muted ? "#F87171" : "#94A3B8";
      if (tier !== "day" && m.x > 0) {
        s += `<line x1="${m.x}" y1="${bandH + majorH}" x2="${m.x}" y2="${GANTT_HEADER_H}" stroke="#E2E8F0" />`;
      }
      const textX = tier === "day" ? m.x + m.w / 2 : m.x + 4;
      const anchor = tier === "day" ? "middle" : "start";
      const clipId = clipRect(m.x, bandH + majorH, m.w, GANTT_HEADER_H - (bandH + majorH));
      s += `<text clip-path="url(#${clipId})" x="${textX}" y="${bandH + majorH + 10}" font-size="9" text-anchor="${anchor}" fill="${color}">${escapeXmlText(minorLabel(m))}</text>`;
      const sub = minorSubLabel(m);
      if (sub) s += `<text clip-path="url(#${clipId})" x="${textX}" y="${bandH + majorH + 20}" font-size="9" text-anchor="${anchor}" fill="${color}">${escapeXmlText(sub)}</text>`;
    });
    return `<defs>${clipDefs}</defs>` + s;
  }

  useImperativeHandle(ref, () => ({
    copyVisiblePng: filename => copyVisibleGanttAsPng({
      filename,
      container: rightRef.current,
      bgSvg: bgSvgRef.current,
      barsSvg: barsSvgRef.current,
      headerMarkup: buildHeaderSvgMarkup(),
      chartWidth,
      headerHeight: GANTT_HEADER_H,
      rows: flat.map(task => ({
        ...task,
        name: task.name || tr("common.untitledTask"),
        collapsed: collapsed.has(task.id),
        baselineName: compareOn ? baselineLabel(comparison.rows.get(task.id)) : undefined,
      })),
      rowStride,
      rowHeight: ROW_H,
      taskHeader: tr("wbs.columns.name"),
    }),
  }));

  return (
    <div className="flex flex-col h-full"
      onBlur={() => { composingRef.current = false; onCommitTaskEdit(); }}
      onKeyDownCapture={e => { if (isComposingEvent(e)) e.stopPropagation(); }}
      onCompositionStart={() => { composingRef.current = true; }}
      onCompositionEnd={() => { composingRef.current = false; }}>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-slate-200 bg-white flex-wrap">
        <IconBtn icon={Plus} label={tr("wbs.toolbar.task")} onClick={() => addTask(false)} small />
        <IconBtn icon={Diamond} label={tr("wbs.toolbar.milestone")} onClick={() => addTask(true)} small />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={ChevronRight} label={tr("wbs.toolbar.indent")} onClick={() => indentTask()} small disabled={!selectedId} />
        <IconBtn icon={ChevronDown} label={tr("wbs.toolbar.outdent")} onClick={() => outdentTask()} small disabled={!selectedId} />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={Trash2} label={tr("common.delete")} onClick={() => deleteTask()} small danger disabled={!selectedId} iconOnly />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={Info} label={tr("wbs.toolbar.details")} onClick={() => selectedId && setDetailId(selectedId)} small disabled={!selectedId} iconOnly />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={Copy} label={tr("wbs.toolbar.copy")} onClick={copySelection} small disabled={!selectedId} iconOnly />
        <IconBtn icon={ClipboardPaste} label={tr("wbs.toolbar.paste")} onClick={pasteSelection} small disabled={!selectedId || !clipboard} iconOnly />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={Undo2} label={tr("wbs.toolbar.undo")} onClick={onUndo} small disabled={!canUndo} iconOnly />
        <IconBtn icon={Redo2} label={tr("wbs.toolbar.redo")} onClick={onRedo} small disabled={!canRedo} iconOnly />
        <div className="flex-1" />
        <div className="flex items-center gap-1">
          <ArrowLeftRight size={13} className="text-slate-400 shrink-0" />
          <select
            value={baselineVersionId || ""}
            onChange={e => setBaselineVersionId(e.target.value || null)}
            title={tr("wbs.compare.title")}
            aria-label={tr("wbs.compare.title")}
            className="text-[11px] border border-slate-200 rounded-sm px-1.5 py-1 bg-white text-slate-600 max-w-[150px]"
          >
            <option value="">{tr("wbs.compare.none")}</option>
            {versions.map(v => <option key={v.id} value={v.id}>{versionNames?.get(v.id) ?? v.name}</option>)}
          </select>
          {compareOn && (
            <span className="text-[10px] text-slate-500" title={tr("wbs.compare.title")}>
              {tr("wbs.compare.byId")}
            </span>
          )}
        </div>
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={Zap} label={tr("gantt.toolbar.inazuma")} onClick={() => setShowInazuma(v => !v)} small active={showInazuma} />
        {showInazuma && (
          <div className="flex items-center gap-1" title={tr("gantt.toolbar.baseDate")}>
            <ScheduleDateInput
              aria-label={tr("gantt.toolbar.baseDate")}
              value={baseDateISO}
              onChange={e => setBaseDateOverride(e.target.value || null)}
              className="text-[11px] border border-slate-200 rounded-sm px-1.5 py-1 bg-white text-slate-600"
            />
            {baseDateISO !== todayISO && (
              <button
                type="button"
                onClick={() => setBaseDateOverride(null)}
                className="text-[10px] text-indigo-600 hover:underline whitespace-nowrap"
                title={tr("gantt.toolbar.resetBaseDateTitle")}
              >{tr("gantt.toolbar.today")}</button>
            )}
          </div>
        )}
        <IconBtn icon={Flame} label={tr("gantt.toolbar.criticalPath")} onClick={() => setShowCritical(v => !v)} small active={showCritical} />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={Save} label={tr("wbs.toolbar.saveVersion")} onClick={() => onSaveVersion()} small />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <IconBtn icon={ZoomOut} label={tr("gantt.toolbar.zoomOut")} iconOnly onClick={() => setDayWidth(w => stepDayWidth(w, -1))} small disabled={dayWidth <= MIN_DAY_WIDTH} />
        <IconBtn icon={ZoomIn} label={tr("gantt.toolbar.zoomIn")} iconOnly onClick={() => setDayWidth(w => stepDayWidth(w, +1))} small disabled={dayWidth >= MAX_DAY_WIDTH} />
      </div>

      {/* When narrow toolbars wrap, keep two task rows and the quick-add row below the sticky header.
          Wide layouts retain the viewport-sized pane used for visible-area PNG export. */}
      <div className="flex flex-1 min-h-0 max-lg:min-h-(--wbs-min-height)"
        style={{ "--wbs-min-height": (GANTT_HEADER_H + 2 * rowStride + ROW_H) + "px" }}>
        {/* 左：WBS テーブル */}
        <div
          ref={leftRef}
          id={tableId}
          onScroll={onScrollLeft}
          onCopy={handleClipboardCopy}
          onPaste={handleClipboardPaste}
          className="overflow-y-auto overflow-x-auto bg-white relative"
          // Let flexbox cap the preferred width during layout, including the
          // first frame of a resize before ResizeObserver updates the ARIA values.
          style={{ width: preferredLeftWidth, minWidth: 0, flexShrink: 1 }}
        >
          {/* ペイン幅が列幅の合計より狭い場合でも列を縮めず、この内側ラッパーの幅（＝列幅の合計）を
              保ったまま、外側（leftRef）の横スクロールで見せる。 */}
          <div key={projectRevision} style={{ width: wbsTotalWidth, minWidth: "100%" }}>
          <div className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200 flex text-[11px] font-medium text-slate-500" style={{ height: GANTT_HEADER_H }}>
            <div style={{ width: colWidths.grip }} className="relative flex items-end justify-center"><ColResizeHandle onResizeStart={e => startColResize(e, "grip")} onReset={e => { e.stopPropagation(); resetColWidth("grip"); }} /></div>
            <div style={{ width: colWidths.wbs }} className="relative px-2 py-2 flex items-end font-mono" title={tr("wbs.columns.wbsTitle")}>WBS<ColResizeHandle onResizeStart={e => startColResize(e, "wbs")} onReset={e => { e.stopPropagation(); resetColWidth("wbs"); }} /></div>
            <div style={{ width: colWidths.name }} className="relative px-2 py-2 flex items-end">{tr("wbs.columns.name")}<ColResizeHandle onResizeStart={e => startColResize(e, "name")} onReset={e => { e.stopPropagation(); resetColWidth("name"); }} /></div>
            <div style={{ width: colWidths.start }} className="relative px-1 py-2 flex items-end">{tr("wbs.columns.start")}<ColResizeHandle onResizeStart={e => startColResize(e, "start")} onReset={e => { e.stopPropagation(); resetColWidth("start"); }} /></div>
            <div style={{ width: colWidths.duration }} className="relative px-1 py-2 flex items-end" title={tr("wbs.columns.durationTitle")}>{tr("wbs.columns.duration")}<ColResizeHandle onResizeStart={e => startColResize(e, "duration")} onReset={e => { e.stopPropagation(); resetColWidth("duration"); }} /></div>
            <div style={{ width: colWidths.finish }} className="relative px-1 py-2 flex items-end">{tr("wbs.columns.finish")}<ColResizeHandle onResizeStart={e => startColResize(e, "finish")} onReset={e => { e.stopPropagation(); resetColWidth("finish"); }} /></div>
            <div style={{ width: colWidths.assignee }} className="relative px-1 py-2 flex items-end" title={tr("wbs.columns.assigneeTitle")}>{tr("wbs.columns.assignee")}<ColResizeHandle onResizeStart={e => startColResize(e, "assignee")} onReset={e => { e.stopPropagation(); resetColWidth("assignee"); }} /></div>
            <div style={{ width: colWidths.sprint }} className="relative px-1 py-2 flex items-end" title={tr("wbs.columns.sprintTitle")}>{tr("wbs.columns.sprint")}<ColResizeHandle onResizeStart={e => startColResize(e, "sprint")} onReset={e => { e.stopPropagation(); resetColWidth("sprint"); }} /></div>
            <div style={{ width: colWidths.progress }} className="relative px-1 py-2 flex items-end" title={tr("wbs.columns.progressTitle")}>{tr("wbs.columns.progress")}<ColResizeHandle onResizeStart={e => startColResize(e, "progress")} onReset={e => { e.stopPropagation(); resetColWidth("progress"); }} /></div>
            <div style={{ width: colWidths.deps }} className="relative px-1 py-2 flex items-end" title={tr("wbs.columns.depsTitle")}>{tr("wbs.columns.deps")}<ColResizeHandle onResizeStart={e => startColResize(e, "deps")} onReset={e => { e.stopPropagation(); resetColWidth("deps"); }} /></div>
            <div style={{ width: colWidths.actions }} className="relative px-1 py-2 flex items-end justify-center" title={tr("common.delete")}><ColResizeHandle onResizeStart={e => startColResize(e, "actions")} onReset={e => { e.stopPropagation(); resetColWidth("actions"); }} /></div>
          </div>
          {rowDrag?.drop && (
            <div
              style={{ position: "absolute", left: 20 + rowDrag.drop.level * 12, right: 8, top: GANTT_HEADER_H + rowDrag.drop.insertIndex * rowStride - 1, height: 2 }}
              className="bg-indigo-500 rounded-sm pointer-events-none z-20"
            />
          )}          {flat.map(t => {
            const sched = schedule.get(t.id);
            const isSelected = selectedId === t.id;
            const isSummary = sched?.isSummary && !isRecurringTask(t);
            const isDragging = rowDrag && rowDrag.dragId === t.id;
            const missingAssignee = t.assigneeId && !resourceById.has(t.assigneeId)
              ? assigneeLabel(t.assigneeId) : undefined;
            const match = comparison?.rows.get(t.id);
            const baselineRow = match?.partial ? null : match?.saved;
            const savedAssigneeId = !baselineRow?.hasChildren && baselineRow?.assigneeId;
            const savedAssignee = savedAssigneeId
              ? comparison.resourcesById.get(savedAssigneeId)?.name || tr("wbs.compare.assigneeIdOnly", { id: savedAssigneeId })
              : "";
            const diffDays = match?.diffDays;
            return (
              <React.Fragment key={t.id}>
              <div
                onClick={e => {
                  setSelectedId(t.id);
                  if (!e.target.closest?.("[data-wbs-cell]")) activeSelectionRef.current = { kind: "row", taskId: t.id };
                }}
                style={{ height: ROW_H, opacity: isDragging ? 0.35 : 1 }}
                className={
                  "flex items-center text-xs border-b border-slate-100 cursor-pointer " +
                  (isSelected ? "bg-indigo-50 " : "hover:bg-slate-50 ") +
                  (showCritical && sched?.critical && !isSummary ? "text-red-600 " : "text-slate-700")
                }
              >
                <div style={{ width: colWidths.grip }} className="flex items-center justify-center">
                  <span
                    onPointerDown={e => startRowDrag(e, t.id)}
                    title={tr("wbs.row.dragTitle")}
                    className="text-slate-300 hover:text-slate-500"
                    style={{ cursor: "grab", touchAction: "none" }}
                  >
                    <GripVertical size={13} />
                  </span>
                </div>
                <div style={{ width: colWidths.wbs }} className="px-1 font-mono text-slate-400 truncate">
                  <button
                    type="button"
                    data-wbs-row-id={t.id}
                    onFocus={() => { activeSelectionRef.current = { kind: "row", taskId: t.id }; setSelectedId(t.id); }}
                    title={tr("wbs.row.selectTitle")}
                    className="w-full text-left rounded-sm px-1 outline-hidden focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300"
                  >
                    {t.wbsNo}
                  </button>
                </div>
                <div style={{ width: colWidths.name }} className="px-1 flex items-center gap-1" >
                  <span style={{ marginLeft: t.level * 12 }} className="flex items-center gap-1 truncate flex-1 min-w-0">
                    {t.hasChildren ? (
                      <button
                        title={tr(collapsed.has(t.id) ? "wbs.row.expandGroup" : "wbs.row.collapseGroup", { number: t.wbsNo, name: t.name })}
                        aria-expanded={!collapsed.has(t.id)}
                        onClick={(e) => { e.stopPropagation(); setCollapsed(prev => { const n = new Set(prev); n.has(t.id) ? n.delete(t.id) : n.add(t.id); return n; }); }}
                        className="text-slate-400 hover:text-slate-700"
                      >
                        {collapsed.has(t.id) ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                      </button>
                    ) : <span style={{ width: 12 }} />}
                    {isRecurringTask(t) && <Repeat2 size={11} className="shrink-0 text-indigo-500" aria-label={tr("recurrence.title")} />}
                    {!t.hasChildren && (
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleMilestone(t.id); }}
                        disabled={isRecurringTask(t)} title={isRecurringTask(t) ? tr("recurrence.cannotConvert") : t.milestone ? tr("wbs.row.toTask") : tr("wbs.row.toMilestone")}
                        className="shrink-0"
                      >
                        <Diamond size={10} className={t.milestone ? "text-amber-500" : "text-slate-300 hover:text-slate-400"} fill={t.milestone ? "#F59E0B" : "none"} />
                      </button>
                    )}
                    <input
                      ref={cellRefCallback(t.id, "name", rowInputRefs)}
                      {...cellInputProps(t.id, "name")}
                      value={t.name}
                      onChange={e => editTask(t.id, "name", { name: e.target.value })}
                      onKeyDown={e => {
                        if (isComposingEvent(e)) return;
                        if (e.key === "Tab") {
                          e.preventDefault();
                          if (e.shiftKey) outdentTask(t.id); else indentTask(t.id);
                          return;
                        }
                        if (handleGridCellKeyDown(e, t.id, "name")) return;
                        if (e.key === "Enter") {
                          e.preventDefault();
                          onCommitTaskEdit();
                          const idx = flat.findIndex(x => x.id === t.id);
                          if (idx !== -1 && idx < flat.length - 1) {
                            moveSelection(t.id, "down");
                          } else {
                            pendingFocusIdRef.current = addTask(false);
                          }
                          return;
                        }
                      }}
                      className={"bg-transparent outline-hidden truncate w-full rounded-sm focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300 " + (isSummary ? "font-semibold" : "")}
                    />
                  </span>
                  {(() => {
                    // 依存関係の矛盾アイコン。折りたたみ中のグループは、配下に隠れている矛盾も知らせる。
                    const rowIssues = issuesByTask.get(t.id) || [];
                    const hiddenIssues = hiddenIssuesByGroup.get(t.id) || [];
                    if (!rowIssues.length && !hiddenIssues.length) return null;
                    const severity = issueSeverityOf([...rowIssues, ...hiddenIssues]);
                    return (
                      <span
                        data-dependency-issue={severity}
                        role="img"
                        aria-label={tr("dependencyIssues.rowIconLabel", { count: rowIssues.length + hiddenIssues.length })}
                        onPointerEnter={e => showBarTooltipAfterDelay(t.id, e.clientX, e.clientY, "issues")}
                        onPointerMove={e => moveBarTooltip(t.id, e.clientX, e.clientY)}
                        onPointerLeave={hideBarTooltip}
                        className={"shrink-0 flex items-center " + (severity === "error" ? "text-red-500" : "text-amber-500")}
                      >
                        <AlertTriangle size={12} />
                      </span>
                    );
                  })()}
                  {compareOn && !comparison.rows.has(t.id) && (
                    <span className="shrink-0 text-[9px] leading-none px-1 py-0.5 rounded-sm bg-emerald-50 text-emerald-600 border border-emerald-200" title={tr("wbs.compare.newTaskTitle")}>{tr("wbs.compare.newTask")}</span>
                  )}
                  <button
                    onClick={(e) => { e.stopPropagation(); setDetailId(t.id); }}
                    title={tr("wbs.row.openDetails")}
                    aria-label={tr("wbs.row.openDetails")}
                    aria-description={`WBS ${t.wbsNo} ${t.name}`}
                    className="shrink-0 text-slate-300 hover:text-indigo-600"
                  >
                    <Info size={11} />
                  </button>
                </div>
                <div style={{ width: colWidths.start }} className="px-1">
                  {!isSummary && !t.hasChildren && (
                    t.milestone ? (
                      <ScheduleDateInput value={t.milestoneMode === "fixed" ? (t.fixedDate || "") : (sched?.schedStart || "")}
                        onChange={e => editTask(t.id, "startDate", { fixedDate: e.target.value, startDate: e.target.value })}
                        ref={cellRefCallback(t.id, "startDate")} {...cellInputProps(t.id, "startDate", t.milestoneMode === "fixed" ? cellLabels.dueDate : cellLabels.startDate)}
                        onKeyDown={e => handleGridCellKeyDown(e, t.id, "startDate")}
                        className={"bg-transparent outline-hidden w-full rounded-sm font-mono text-[11px] focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300 " + (autoScheduleHighlightIds.has(t.id) ? "font-bold" : "")} />
                    ) : (
                      <ScheduleDateInput value={t.startDate || ""} readOnly={isRecurringTask(t)} title={isRecurringTask(t) ? tr("recurrence.editOrigin") : undefined} onClick={() => { if (isRecurringTask(t)) setDetailId(t.id); }} onChange={e => editTask(t.id, "startDate", { startDate: e.target.value })}
                        ref={cellRefCallback(t.id, "startDate")} {...cellInputProps(t.id, "startDate")}
                        onKeyDown={e => handleGridCellKeyDown(e, t.id, "startDate")}
                        className={"bg-transparent outline-hidden w-full rounded-sm font-mono text-[11px] focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300 " + (autoScheduleHighlightIds.has(t.id) ? "font-bold" : "")} />
                    )
                  )}
                  {isSummary && <span className="font-mono text-[11px] text-slate-400">{fmtDateCompact(sched?.schedStart)}</span>}
                </div>
                <div style={{ width: colWidths.duration }} className="px-1">
                  {!isSummary && !t.hasChildren && !t.milestone && (
                    <input type="number" min={0} max={isRecurringTask(t) ? MAX_RECURRENCE_SPAN_DAYS : undefined} step={0.5} value={t.duration} title={tr("wbs.row.durationTitle")}
                      onChange={e => editTask(t.id, "duration", { duration: effortHundredths(Number(e.target.value)) / 100 })}
                      ref={cellRefCallback(t.id, "duration")} {...cellInputProps(t.id, "duration")}
                      onKeyDown={e => handleGridCellKeyDown(e, t.id, "duration")}
                      className={numberCellClass(t.duration)} />
                  )}
                </div>
                <div style={{ width: colWidths.finish }} className="px-1 font-mono text-[11px] text-slate-500">{fmtDateCompact(sched?.schedFinish)}</div>
                <div style={{ width: colWidths.assignee }} className="px-1">
                  {!isSummary && !t.hasChildren && (
                    t.milestone ? (
                      <select value={t.milestoneMode || "flexible"} onChange={e => updateTask(t.id, { milestoneMode: e.target.value })}
                        title={tr("wbs.row.milestoneModeTitle")}
                        ref={cellRefCallback(t.id, "assignee")} {...cellInputProps(t.id, "assignee", cellLabels.milestoneMode)}
                        onKeyDown={e => handleGridCellKeyDown(e, t.id, "assignee")}
                        className="bg-transparent outline-hidden w-full rounded-sm text-[11px] focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300">
                        <option value="flexible">{tr("wbs.milestoneMode.flexible")}</option>
                        <option value="fixed">{tr("wbs.milestoneMode.fixed")}</option>
                      </select>
                    ) : (
                      <select title={missingAssignee ?? assigneeOptions.get(t.assigneeId)?.label} value={t.assigneeId || ""} onChange={e => updateTask(t.id, { assigneeId: e.target.value || null })}
                        ref={cellRefCallback(t.id, "assignee")} {...cellInputProps(t.id, "assignee")}
                        onKeyDown={e => handleGridCellKeyDown(e, t.id, "assignee")}
                        className="bg-transparent outline-hidden w-full rounded-sm text-[11px] focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300">
                        <option value="">—</option>
                        {missingAssignee && <option disabled value={t.assigneeId}>{missingAssignee}</option>}
                        {resources.map(r => <option key={r.id} value={r.id}>{assigneeOptions.get(r.id).label}</option>)}
                      </select>
                    )
                  )}
                </div>
                <div style={{ width: colWidths.sprint }} className="px-1">
                  {!isSummary && !t.hasChildren && (
                    <SprintMultiSelect sprintIds={t.sprintIds} sprints={sprints} options={sprintOptions}
                      onChange={next => updateTask(t.id, { sprintIds: next })}
                      inputRef={cellRefCallback(t.id, "sprint")} inputProps={cellInputProps(t.id, "sprint")}
                      onKeyDown={e => handleGridCellKeyDown(e, t.id, "sprint")} />
                  )}
                </div>
                <div style={{ width: colWidths.progress }} className="px-1">
                  {isRecurringTask(t) ? (
                    <div className="flex items-center gap-0.5">
                      <input type="text" readOnly value={sched?.recurrenceMetadata?.activeOccurrenceCount ? String(sched.progress) : "—"}
                        title={tr("recurrence.aggregateProgress") + ". " + tr("recurrence.aggregateNote")}
                        ref={cellRefCallback(t.id, "progress")} {...cellInputProps(t.id, "progress", cellLabels.averageProgress)}
                        onClick={() => setDetailId(t.id)} onKeyDown={e => handleGridCellKeyDown(e, t.id, "progress")}
                        className="bg-transparent outline-hidden w-full rounded-sm font-mono text-[11px] text-slate-500 focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300" />
                      {!!sched?.recurrenceMetadata?.activeOccurrenceCount && <span className="text-[10px] text-slate-400 shrink-0">%</span>}
                    </div>
                  ) : !isSummary && !t.hasChildren ? (
                    t.milestone ? (
                      <MilestoneProgress progress={t.progress} title={tr("wbs.row.doneCheckTitle")}
                        onChange={e => updateTask(t.id, { progress: e.target.checked ? 100 : 0 })}
                        ref={cellRefCallback(t.id, "progress")} {...cellInputProps(t.id, "progress", cellLabels.completed)}
                        onKeyDown={e => handleGridCellKeyDown(e, t.id, "progress")}
                        className="rounded-sm focus:ring-2 focus:ring-indigo-300" />
                    ) : (
                      <div className="flex items-center gap-0.5">
                        <input type="number" min={0} max={100} step="any" value={t.progress || 0}
                          title={tr("wbs.row.progressTitle")}
                          onChange={e => editTask(t.id, "progress", { progress: Math.max(0, Math.min(100, parseFloat(e.target.value || "0"))) })}
                          ref={cellRefCallback(t.id, "progress")} {...cellInputProps(t.id, "progress")}
                          onKeyDown={e => handleGridCellKeyDown(e, t.id, "progress")}
                          className={numberCellClass(t.progress)} />
                        <span className="text-[10px] text-slate-400 shrink-0">%</span>
                      </div>
                    )
                  ) : (
                    <span className="font-mono text-[11px] text-slate-400">{isSummary ? `${sched?.progress ?? 0}%` : ""}</span>
                  )}
                </div>
                <div style={{ width: colWidths.deps }} className="px-1">
                  <DepInput key={taskContextRevision} deps={t.predecessors} idToNo={idToNo} noToId={noToId}
                    mappingKey={dependencyMappingKey} onChange={d => updateTask(t.id, { predecessors: d })}
                    getPasteText={e => dependencyPasteText(e, t)}
                    inputRef={cellRefCallback(t.id, "predecessors")} inputProps={cellInputProps(t.id, "predecessors")}
                    onKeyDown={e => handleGridCellKeyDown(e, t.id, "predecessors")} />
                </div>
                <div style={{ width: colWidths.actions }} className="px-1 flex items-center justify-center">
                  <button
                    onClick={(e) => { e.stopPropagation(); deleteTask(t.id); }}
                    title={tr("common.delete")}
                    aria-description={`WBS ${t.wbsNo} ${t.name}`}
                    className="text-slate-300 hover:text-red-500"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              {compareOn && (
                <div data-baseline-row={t.id} style={{ height: ROW_H_BASE }} className="flex items-center text-[10px] border-b border-slate-100 bg-slate-50">
                  <div style={{ width: colWidths.grip }} />
                  <div style={{ width: colWidths.wbs }} />
                  <div style={{ width: colWidths.name }} className="px-1 flex items-center gap-1.5 min-w-0">
                    <span style={{ marginLeft: t.level * 12 + 12 }} className="w-[3px] self-stretch my-0.5 rounded-xs bg-slate-300 shrink-0" />
                    <span className={match ? "truncate italic text-slate-500" : "truncate text-slate-500"}
                      title={match?.partial ? tr("wbs.compare.partialTitle") : match ? tr("wbs.compare.baselineTitle", { name: baselineName }) : undefined}>
                      {baselineLabel(match)}
                    </span>
                  </div>
                  <div style={{ width: colWidths.start }} className="px-1 font-mono text-slate-400" title={baselineRow ? fmtDateCompact(baselineRow.schedStart) : ""}>
                    {baselineRow ? fmtDateCompact(baselineRow.schedStart) : ""}
                  </div>
                  <div style={{ width: colWidths.duration }} className="px-1 font-mono text-slate-400">
                    {baselineRow && !baselineRow.hasChildren && !baselineRow.milestone ? baselineRow.duration : ""}
                  </div>
                  <div style={{ width: colWidths.finish }} className="px-1 font-mono text-slate-400 flex items-center gap-1 truncate" title={baselineRow ? fmtDateCompact(baselineRow.schedFinish) : ""}>
                    <span>{baselineRow ? fmtDateCompact(baselineRow.schedFinish) : ""}</span>
                    {diffDays != null && diffDays !== 0 && (
                      <span
                        className={"font-sans font-medium shrink-0 " + (diffDays > 0 ? "text-orange-600" : "text-emerald-600")}
                        title={finishDifference(diffDays)}
                      >
                        {diffDays > 0 ? `+${diffDays}` : `${diffDays}`}
                      </span>
                    )}
                    {diffDays === 0 && <span className="font-sans text-slate-300 shrink-0" title={tr("wbs.compare.same")}>±0</span>}
                  </div>
                  <div style={{ width: colWidths.assignee }} className="px-1 text-slate-400 truncate" title={savedAssignee || undefined}>
                    {savedAssignee}
                  </div>
                  <div style={{ width: colWidths.sprint }} />
                  <div style={{ width: colWidths.progress }} className="px-1 font-mono text-slate-400">
                    {baselineRow?.progress != null ? `${baselineRow.progress}%` : ""}
                  </div>
                  <div style={{ width: colWidths.deps }} />
                  <div style={{ width: colWidths.actions }} />
                </div>
              )}
              </React.Fragment>
            );
          })}
          <div style={{ height: ROW_H }} className="flex items-center text-xs border-b border-slate-100">
            <div style={{ width: colWidths.grip }} />
            <div style={{ width: colWidths.wbs }} className="px-2" />
            <div style={{ width: colWidths.name }} className="px-1 flex items-center gap-1">
              <span style={{ width: 12 }} />
              <Plus size={12} className="text-slate-300 shrink-0" />
              <input
                ref={newTaskInputRef}
                value={newTaskName}
                onChange={e => setNewTaskName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "ArrowUp") { e.preventDefault(); if (flat.length > 0) selectAndFocusRow(flat[flat.length - 1].id); return; }
                  if (e.key !== "Enter" || e.nativeEvent.isComposing || e.keyCode === 229) return; // IME確定のEnterでは追加しない
                  e.preventDefault();
                  addQuickTask();
                }}
                placeholder={tr("wbs.newTaskPlaceholder")}
                className="flex-1 min-w-0 bg-transparent outline-hidden text-slate-700 placeholder-slate-400 truncate"
              />
            </div>
            <div style={{ width: colWidths.start }} />
            <div style={{ width: colWidths.duration }} />
            <div style={{ width: colWidths.finish }} />
            <div style={{ width: colWidths.assignee }} />
            <div style={{ width: colWidths.sprint }} />
            <div style={{ width: colWidths.progress }} />
            <div style={{ width: colWidths.deps }} />
            <div style={{ width: colWidths.actions }} />
          </div>
          </div>
        </div>

        {/* ペイン境界（WBS表とガントチャートの幅配分をドラッグで調整） */}
        <div
          ref={dividerRef} role="separator" tabIndex={0} aria-orientation="vertical"
          aria-controls={tableId} aria-label={tr("wbs.paneLabel")} aria-description={tr("wbs.paneKeys")}
          aria-valuemin={minPaneWidth} aria-valuemax={Math.max(maxPaneWidth, effectiveLeftWidth)} aria-valuenow={effectiveLeftWidth}
          onPointerDown={startPaneResize} onKeyDown={resizePaneByKey}
          onDoubleClick={resetPaneWidth}
          title={tr("wbs.paneResizeTitle")}
          className="w-1.5 max-lg:w-6 flex items-center justify-center shrink-0 cursor-col-resize bg-slate-200 hover:bg-indigo-400/60 active:bg-indigo-500/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600"
          style={{ touchAction: "none" }}
        >
          <span aria-hidden="true" className="lg:hidden w-1 h-8 rounded-full bg-slate-400" />
        </div>

        {/* 右：ガントチャート */}
        <div ref={rightRef} onScroll={onScrollRight} className="overflow-auto flex-1 bg-white">
          <div style={{ width: chartWidth, minWidth: "100%" }}>
            <div className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200" style={{ height: GANTT_HEADER_H }}>
              <div className="relative border-b border-slate-200" style={{ height: 16 }}>
                {sprintBands.map(({ sprint, x, w }) => {
                  const c = sprintColorForId(sprint.id);
                  return (
                    <div key={sprint.id}
                      title={sprintBandLabel(sprint)}
                      style={{ position: "absolute", left: x, width: w, height: 16, background: c.band }}
                      className="flex items-center justify-center text-[9px] font-medium overflow-hidden whitespace-nowrap">
                      <span style={{ color: c.text }} className="truncate px-1">
                        {sprintBandLabel(sprint)}
                      </span>
                    </div>
                  );
                })}
              </div>
              <div className="relative h-5 border-b border-slate-200 text-[10px] text-slate-500">
                {axis.major.map(b => (
                  <div key={b.key} style={{ position: "absolute", left: b.x, width: b.w }} className="px-1 border-l border-slate-200 truncate">{b.label}</div>
                ))}
              </div>
              <div className="relative text-[9px] text-slate-400" style={{ height: GANTT_HEADER_H - 36 }}>
                <GanttDateTicks paneRef={rightRef} viewportWidth={viewportWidth} ticks={axis.minor}
                  tier={tier} minorLabel={minorLabel} minorSubLabel={minorSubLabel} />
              </div>
            </div>
            <div className="relative">
              {/* 背景（スプリント帯・週末・祝日） */}
              <svg ref={bgSvgRef} width={chartWidth} height={bodyHeight} style={{ position: "absolute", top: 0, left: 0 }}>
                {sprintBands.map(({ sprint, x, w }) => (
                  <rect key={sprint.id} x={x} y={0} width={w} height={bodyHeight} fill={sprintColorForId(sprint.id).band} opacity={0.45} />
                ))}
                {dayCells.map(c => (c.weekend || c.holiday) && (
                  <rect key={c.iso} x={c.x} y={0} width={dayWidth} height={bodyHeight} fill={c.holiday ? "#FEF3C7" : "#F1F5F9"} />
                ))}
                {dayCells.map(c => c.workdayOverride && (
                  <rect key={`w-${c.iso}`} x={c.x} y={0} width={dayWidth} height={bodyHeight} fill="#EFF6FF" />
                ))}
                {/* 週・月へ縮約表示した粒度では、日単位の網掛けの代わりに目盛りの境界へ縦罫線を引く。 */}
                {tier !== "day" && axis.minor.map(m => m.x > 0 && (
                  <line key={`grid-${m.key}`} x1={m.x} x2={m.x} y1={0} y2={bodyHeight} stroke="#E2E8F0" strokeWidth={1} />
                ))}
                {xOf(baseDateISO) >= 0 && xOf(baseDateISO) <= chartWidth && (
                  <line x1={xOf(baseDateISO) + dayWidth / 2} x2={xOf(baseDateISO) + dayWidth / 2} y1={0} y2={bodyHeight} stroke="#DC2626" strokeDasharray="3,3" strokeWidth={1} />
                )}
                {flat.map((t, i) => <line key={t.id} x1={0} x2={chartWidth} y1={(i + 1) * rowStride} y2={(i + 1) * rowStride} stroke="#F1F5F9" />)}
                <GanttDeps flat={flat} schedule={schedule} xOf={xOf} dayWidth={dayWidth} rowStride={rowStride} showCritical={showCritical} />
              </svg>
              {/* バー */}
              <svg key={projectRevision} ref={barsSvgRef} width={chartWidth} height={bodyHeight} style={{ position: "relative" }}>
                {linkDrag && (() => {
                  const rowIndex = Math.max(0, Math.min(flat.length - 1, Math.floor(linkDrag.y2 / rowStride)));
                  const targetTask = flat[rowIndex];
                  if (!targetTask || targetTask.hasChildren || targetTask.id === linkDrag.fromId) return null;
                  return <rect x={0} y={rowIndex * rowStride} width={chartWidth} height={ROW_H} fill="#EEF2FF" />;
                })()}
                {flat.map((t, i) => {
                  const s = schedule.get(t.id);
                  const y = i * rowStride;
                  // バージョン比較：現在レーン（上段, 高さROW_H）の直下に基準レーン（下段, 高さROW_H_BASE）を描く。
                  const match = comparison?.rows.get(t.id);
                  const baselineRow = match?.saved;
                  const baseY = y + ROW_H;
                  const baselineEl = match ? (() => {
                    if (match.occurrences) return <g data-baseline-task={t.id}>{Array.from(match.occurrences.values(), ({ saved: occurrence }) => {
                      const startX = xOf(occurrence.schedStart);
                      const width = Math.max(2, xOf(occurrence.schedFinish) + dayWidth - startX);
                      return <g key={occurrence.occurrenceDate}>
                        <rect data-baseline-occurrence={occurrence.occurrenceDate} x={startX} y={baseY + 4} width={width} height={Math.max(4, ROW_H_BASE - 8)} rx={3} fill="#94A3B8" opacity={0.85}>
                          <title>{tr("recurrence.baselineOccurrence", { date: occurrence.occurrenceDate }) + (occurrence.skipped ? ` (${tr("recurrence.skipped")})` : "")}</title>
                        </rect>
                        {occurrence.skipped && <rect x={startX} y={baseY + 4} width={width} height={Math.max(4, ROW_H_BASE - 8)} rx={3} fill="url(#ganttSkippedHatch)" />}
                      </g>;
                    })}</g>;
                    const bx1 = xOf(baselineRow.schedStart);
                    const bx2 = xOf(baselineRow.schedFinish) + dayWidth;
                    if (baselineRow.milestone && !baselineRow.hasChildren) {
                      const cx = bx1 + dayWidth / 2, cy = baseY + ROW_H_BASE / 2;
                      return <rect data-baseline-task={t.id} x={cx - 4} y={cy - 4} width={8} height={8} fill="#94A3B8" transform={`rotate(45 ${cx} ${cy})`} />;
                    }
                    if (baselineRow.hasChildren) {
                      const y2 = baseY + ROW_H_BASE / 2;
                      return <path data-baseline-task={t.id} d={`M${bx1},${y2 - 3} L${bx1},${y2 + 3} L${bx2},${y2 + 3} L${bx2},${y2 - 3}`} stroke="#94A3B8" strokeWidth={2} fill="none" />;
                    }
                    return <rect data-baseline-task={t.id} x={bx1} y={baseY + 4} width={Math.max(2, bx2 - bx1)} height={Math.max(4, ROW_H_BASE - 8)} rx={3} fill="#94A3B8" opacity={0.85} />;
                  })() : null;
                  if (!s || !s.schedStart) return baselineEl ? <React.Fragment key={t.id}>{baselineEl}</React.Fragment> : null;
                  const x1 = xOf(s.schedStart);
                  const x2 = xOf(s.schedFinish) + dayWidth;
                  // A milestone can become a group via Indent. Its leaf settings
                  // are kept for Outdent, but its dates now describe the children.
                  const isMilestone = t.milestone && !s.isSummary;
                  const color = isMilestone ? "#F59E0B" : (showCritical && s.critical) ? "#DC2626" : s.isSummary ? "#334155" : "#6366F1";
                  // 依存関係の矛盾があるタスクは、塗り色を変えずに破線の枠線で囲む（クリティカル・マイルストーンと区別するため）。
                  // 折りたたみ中のグループは、配下に隠れている矛盾も含めて示す。
                  const issueSeverity = issueSeverityOf([...(issuesByTask.get(t.id) || []), ...(hiddenIssuesByGroup.get(t.id) || [])]);
                  const issueOutline = issueSeverity
                    ? { fill: "none", stroke: ISSUE_OUTLINE_COLOR[issueSeverity], strokeWidth: 1.5, strokeDasharray: "4,2", "data-dependency-issue": issueSeverity }
                    : null;
                  const handle = (hx, hy) => (
                    <circle cx={hx} cy={hy} r={4} fill="white" stroke="#4F46E5" strokeWidth={1.5}
                      style={{ cursor: "crosshair" }}
                      onPointerDown={e => startLinkDrag(e, t.id, hx, hy)} />
                  );
                  if (isRecurringTask(t)) {
                    return <React.Fragment key={t.id}>
                      {(s.occurrences || []).map(o => {
                        if (!o.schedStart || !o.schedFinish) return null;
                        const ox = xOf(o.schedStart), ow = Math.max(3, xOf(o.schedFinish) + dayWidth - ox);
                        const overridden = ["startDate", "endDate", "predecessors"].some(field => Object.hasOwn(t.occurrenceOverrides?.[o.occurrenceDate] || {}, field));
                        const skipped = o.skipped === true;
                        const progress = Math.max(0, Math.min(100, o.progress || 0));
                        const occurrenceColor = skipped ? "#94A3B8" : progress >= 100 ? "#059669" : showCritical && o.critical ? "#DC2626" : overridden ? "#14B8A6" : "#6366F1";
                        const status = skipped ? tr("recurrence.skipped") : tr("recurrence.progressStatus", { progress });
                        const label = tr("recurrence.barLabel", { name: t.name, date: o.occurrenceDate, start: fmtDate(o.schedStart), finish: fmtDate(o.schedFinish), status });
                        return <g key={o.id} data-occurrence-date={o.occurrenceDate} data-series-id={t.id} data-overridden={overridden || undefined} data-skipped={skipped || undefined} data-progress={skipped ? undefined : progress}
                          tabIndex={0} role="button" aria-haspopup="dialog" aria-label={compareOn ? `${label} ${occurrenceComparison(t, o)}` : label}
                          className="focus-visible:outline-2 focus-visible:outline-indigo-600" style={{ cursor: "pointer" }}
                          onClick={() => openOccurrence(t.id, o.occurrenceDate)}
                          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); openOccurrence(t.id, o.occurrenceDate); } }}
                          onPointerEnter={e => showBarTooltipAfterDelay(t.id, e.clientX, e.clientY, "bar", o.occurrenceDate)}
                          onPointerMove={e => moveBarTooltip(t.id, e.clientX, e.clientY)} onPointerLeave={hideBarTooltip}
                          onFocus={e => showBarTooltipOnFocus(e, t.id, o.occurrenceDate)} onBlur={hideBarTooltip}>
                          <title>{label}</title>
                          <rect x={ox} y={y + 6} width={ow} height={ROW_H - 12} rx={4} fill={occurrenceColor} opacity={0.45} />
                          {!skipped && progress > 0 && <rect data-occurrence-progress-fill="true" x={ox} y={y + 6} width={ow * progress / 100} height={ROW_H - 12} rx={4} fill={occurrenceColor} opacity={0.95} />}
                          {skipped && <>
                            <rect data-occurrence-skipped-mark="true" x={ox} y={y + 6} width={ow} height={ROW_H - 12} rx={4} fill="url(#ganttSkippedHatch)" stroke="#64748B" strokeWidth={1} />
                            {ow >= 28 && <text x={ox + ow / 2} y={y + ROW_H / 2 + 3} textAnchor="middle" fontSize={9} fill="#334155" paintOrder="stroke" stroke="#E2E8F0" strokeWidth={2} {...(ow < 52 ? { textLength: ow - 6, lengthAdjust: "spacingAndGlyphs" } : {})}>{tr("recurrence.skipped")}</text>}
                          </>}
                          {overridden && !skipped && <rect x={ox} y={y + 6} width={ow} height={ROW_H - 12} rx={4} fill="none" stroke={occurrenceColor} strokeWidth={2} strokeDasharray="3,2" />}
                          {issueOutline && <rect x={ox - 2} y={y + 3} width={ow + 4} height={ROW_H - 6} rx={5} {...issueOutline} />}
                        </g>;
                      })}
                      {baselineEl}
                    </React.Fragment>;
                  }
                  if (isMilestone) {
                    const cx = x1 + dayWidth / 2, cy = y + ROW_H / 2;
                    return (
                      <React.Fragment key={t.id}>
                        <g
                          onPointerEnter={e => showBarTooltipAfterDelay(t.id, e.clientX, e.clientY)}
                          onPointerMove={e => moveBarTooltip(t.id, e.clientX, e.clientY)}
                          onPointerLeave={hideBarTooltip}
                          tabIndex={0} role="group"
                          aria-label={buildBarTooltipLines(t, s).join(tr("gantt.tooltip.ariaSeparator"))}
                          onFocus={e => showBarTooltipOnFocus(e, t.id)}
                          onBlur={hideBarTooltip}
                        >
                          <rect x={cx - 6} y={cy - 6} width={12} height={12} fill={color} transform={`rotate(45 ${cx} ${cy})`} stroke="white" strokeWidth={1} />
                          {issueOutline && <rect x={cx - 9.5} y={cy - 9.5} width={19} height={19} transform={`rotate(45 ${cx} ${cy})`} {...issueOutline} />}
                          <text x={cx + 12} y={cy + 4} fontSize={10} fill="#475569">{t.name}{t.milestoneMode === "fixed" ? tr("gantt.fixedMilestoneSuffix", { date: fmtDate(t.fixedDate) }) : ""}</text>
                          {handle(cx + 9, cy)}
                        </g>
                        {baselineEl}
                      </React.Fragment>
                    );
                  }
                  if (s.isSummary) {
                    const y2 = y + ROW_H / 2;
                    return (
                      <React.Fragment key={t.id}>
                        <g>
                          <path d={`M${x1},${y2 - 5} L${x1},${y2 + 5} L${x2},${y2 + 5} L${x2},${y2 - 5}`} stroke={color} strokeWidth={3} fill="none" />
                          {issueOutline && <rect x={x1 - 4} y={y2 - 9} width={Math.max(2, x2 - x1) + 8} height={18} rx={3} {...issueOutline} />}
                          <text x={x2 + 6} y={y2 + 4} fontSize={10} fontWeight={600} fill="#334155">{t.name}</text>
                        </g>
                        {baselineEl}
                      </React.Fragment>
                    );
                  }
                  const barW = Math.max(2, x2 - x1);
                  const prog = Math.max(0, Math.min(100, t.progress || 0));
                  // 進捗の塗りは、進捗率を工数に対する割合として日別割当の累積から求める（稲妻線と同じ位置）。
                  const progPoint = prog > 0 && s.allocation ? allocationProgressPoint(s.allocation.alloc, prog / 100) : null;
                  const progW = progPoint
                    ? Math.max(0, Math.min(barW, xOf(progPoint.date) + progPoint.dayFraction * dayWidth - x1))
                    : (barW * prog) / 100;
                  // 非稼働日の網掛け（バーの外形を保つため、バーと同形のclipPathでクリップする）。
                  // month tier では日単位の背景網掛け自体を出していないため、ここでも合わせて省略する。
                  // タスクIDはインポートしたJSON由来の任意文字列（空白・)・#等を含みうる）なので、
                  // SVGのid/url(#...)参照としてそのまま使わず、行インデックス（常にURL安全）を使う。
                  const clipId = `taskbar-clip-${i}`;
                  const nonWorkdaySegs = tier !== "month" ? nonWorkdaySegments(cal, s.schedStart, s.schedFinish) : [];
                  // 稼働上限により割当のない稼働日（非割当日）は、非稼働日とは別の模様（格子）で網掛けする。
                  const idleRuns = tier !== "month" && s.allocation ? consecutiveDateRuns(s.allocation.idle.map(d => d.date)) : [];
                  return (
                    <React.Fragment key={t.id}>
                      <g
                        onPointerEnter={e => showBarTooltipAfterDelay(t.id, e.clientX, e.clientY)}
                        onPointerMove={e => moveBarTooltip(t.id, e.clientX, e.clientY)}
                        onPointerLeave={hideBarTooltip}
                        // キーボード・スクリーンリーダーからも、ツールチップと同じ内容（非割当日の理由を含む）を確認できるようにする
                        tabIndex={0}
                        role="group"
                        data-task-bar={t.id}
                        aria-label={buildBarTooltipLines(t, s).join(tr("gantt.tooltip.ariaSeparator"))}
                        onFocus={e => showBarTooltipOnFocus(e, t.id)}
                        onBlur={hideBarTooltip}
                      >
                        {(nonWorkdaySegs.length > 0 || idleRuns.length > 0) && (
                          <clipPath id={clipId}><rect x={x1} y={y + 6} width={barW} height={ROW_H - 12} rx={4} /></clipPath>
                        )}
                        <rect x={x1} y={y + 6} width={barW} height={ROW_H - 12} rx={4} fill={color} opacity={0.35} />
                        {progW > 0 && <rect x={x1} y={y + 6} width={progW} height={ROW_H - 12} rx={4} fill={color} opacity={0.95} />}
                        {nonWorkdaySegs.map(seg => {
                          const hx1 = xOf(seg.start), hx2 = xOf(seg.end) + dayWidth;
                          return (
                            <rect key={`nw-${seg.start}`} x={hx1} y={y + 6} width={Math.max(0, hx2 - hx1)} height={ROW_H - 12}
                              clipPath={`url(#${clipId})`} fill="url(#ganttNonWorkdayHatch)" opacity={0.4} />
                          );
                        })}
                        {idleRuns.map(run => {
                          const hx1 = xOf(run.start), hx2 = xOf(run.end) + dayWidth;
                          return (
                            <rect key={`idle-${run.start}`} x={hx1} y={y + 6} width={Math.max(0, hx2 - hx1)} height={ROW_H - 12}
                              clipPath={`url(#${clipId})`} fill="url(#ganttIdleHatch)" opacity={0.75} data-unallocated="capacity" />
                          );
                        })}
                        <text x={x2 + 6} y={y + ROW_H / 2 + 4} fontSize={10} fill="#475569">{t.name}{t.assigneeId ? ` · ${assigneeLabel(t.assigneeId)}` : ""}{prog > 0 ? ` (${prog}%)` : ""}</text>
                        {issueOutline && <rect x={x1 - 3} y={y + 3} width={barW + 6} height={ROW_H - 6} rx={6} {...issueOutline} />}
                        {handle(x2, y + ROW_H / 2)}
                      </g>
                      {baselineEl}
                    </React.Fragment>
                  );
                })}
                {showInazuma && <InazumaLine flat={flat} schedule={schedule} xOf={xOf} dayWidth={dayWidth} cal={cal} baseDateISO={baseDateISO} rowStride={rowStride} />}
                {linkDrag && (
                  <path d={`M${linkDrag.x1},${linkDrag.y1} L${linkDrag.x2},${linkDrag.y2}`}
                    stroke="#4F46E5" strokeWidth={1.5} strokeDasharray="4,3" fill="none" markerEnd="url(#ganttLinkArrow)" />
                )}
                <defs>
                  <marker id="ganttLinkArrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                    <path d="M0,0 L7,3.5 L0,7 Z" fill="#4F46E5" />
                  </marker>
                  {/* 非稼働日の網掛け模様。斜めの白線を重ねることで、バーの色（通常/クリティカル/サマリー）が
                      変わっても一貫して視認できるようにする。透明度は模様を使う側（<rect opacity>）で調整する。 */}
                  <pattern id="ganttSkippedHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="6" stroke="#64748B" strokeWidth="1.2" />
                  </pattern>
                  <pattern id="ganttNonWorkdayHatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="6" stroke="#FFFFFF" strokeWidth="3" />
                  </pattern>
                  {/* 稼働上限による非割当日の網掛け模様。非稼働日（斜線）と区別できるよう格子にする。 */}
                  <pattern id="ganttIdleHatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <line x1="0" y1="0" x2="0" y2="5" stroke="#FFFFFF" strokeWidth="1.6" />
                    <line x1="0" y1="0" x2="5" y2="0" stroke="#FFFFFF" strokeWidth="1.6" />
                  </pattern>
                </defs>
              </svg>
            </div>
          </div>
        </div>
      </div>
      {barTooltip && (() => {
        const tt = flat.find(f => f.id === barTooltip.taskId);
        const seriesSchedule = tt && schedule.get(tt.id);
        const ts = barTooltip.occurrenceDate ? seriesSchedule?.occurrences?.find(o => o.occurrenceDate === barTooltip.occurrenceDate) : seriesSchedule;
        const issuesOnly = barTooltip.kind === "issues";
        if (!tt || (!ts && !issuesOnly)) return null;
        const lines = issuesOnly ? [`${tt.wbsNo ? `${tt.wbsNo} ` : ""}${tt.name}`] : buildBarTooltipLines(tt, ts);
        const issueLines = (issuesByTask.get(tt.id) || []).map(issue => ({
          severity: issue.severity,
          text: tr("dependencyIssues.tooltipLine", { label: dependencyIssueLabel(tr, issue.code), message: formatDependencyIssueMessage(tr, issue) }),
        }));
        const hiddenIssues = issuesOnly ? (hiddenIssuesByGroup.get(tt.id) || []) : [];
        if (hiddenIssues.length) {
          issueLines.push({ severity: issueSeverityOf(hiddenIssues), text: tr("dependencyIssues.hiddenInGroup", { count: hiddenIssues.length }) });
        }
        // 初期位置はポインタ位置基準の仮置き。実サイズ確定後に useLayoutEffect が画面内へクランプし直す。
        return (
          <div
            ref={barTooltipRef}
            style={{
              position: "fixed", left: barTooltip.x + 14, top: barTooltip.y + 14, zIndex: 50, pointerEvents: "none",
              // 画面右端の近くでも内容に合わせた幅で測れるようにする（既定の幅だと右端までの残り幅に縮んで折り返してしまい、
              // 位置確定の useLayoutEffect が縮んだ幅を測る）。非割当の区間など行が長い場合は最大幅を広げる。
              width: "max-content",
              maxWidth: (issueLines.length || lines.some(l => l.startsWith(tr("common.bullet")))) ? 340 : 260,
            }}
            className="bg-slate-800 text-white text-[11px] leading-relaxed rounded-md shadow-lg px-3 py-2"
          >
            {lines.map((line, idx) => <div key={idx} className={idx === 0 ? "font-semibold mb-0.5" : ""}>{line}</div>)}
            {issueLines.length > 0 && (
              <div className={(issuesOnly ? "" : "mt-1 pt-1 border-t border-slate-600 ") + "space-y-0.5"}>
                {issueLines.map((line, idx) => (
                  <div key={`issue-${idx}`} className={"flex gap-1 " + (line.severity === "error" ? "text-red-300" : "text-amber-300")}>
                    <AlertTriangle size={11} className="shrink-0 mt-[3px]" />
                    <span>{line.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}
      {detailId && (
        <TaskDetailModal
          task={allFlat.find(f => f.id === detailId)}
          initialOccurrenceDate={detailOccurrenceDate}
          schedule={schedule}
          tasks={tasks}
          resources={resources}
          sprints={sprints}
          idToNo={idToNo}
          noToId={noToId}
          getDependencyPasteText={dependencyPasteText}
          onUpdate={patch => updateTask(detailId, patch)}
          onEdit={(column, patch) => editTask(detailId, column, patch)}
          onCommitEdit={onCommitTaskEdit}
          onToggleMilestone={() => toggleMilestone(detailId)}
          onClose={() => { onCommitTaskEdit(); composingRef.current = false; setDetailId(null); setDetailOccurrenceDate(null); }}
          autoScheduleHighlightIds={autoScheduleHighlightIds}
          taskContextRevision={taskContextRevision}
        />
      )}
    </div>
  );
});
