import React, { useEffect } from "react";
import { ScheduleDateInput } from "./ScheduleDateInput.jsx";
import { X, Diamond } from "lucide-react";
import { formatDepLabel, dependencyKey } from "../lib/deps.js";
import { effortHundredths } from "../lib/effortPrecision.js";
import { IconBtn } from "./IconBtn.jsx";
import { useI18n } from "./I18nProvider.jsx";
import { MilestoneProgress } from "./MilestoneProgress.jsx";
import { RecurrenceEditor } from "./RecurrenceEditor.jsx";
import { MissingSprintButtons } from "./MissingSprintButtons.jsx";
import { resourceChoices, sprintChoices } from "../lib/assignmentChoices.js";
import { splitSprintAssignments } from "../lib/sprints.js";
import { isRecurringTask, generateOccurrences, MAX_RECURRENCE_SPAN_DAYS } from "../lib/recurrence.js";
import { DepInput } from "./DepInput.jsx";
import { useVisualViewport } from "./useVisualViewport.js";
import { useDialogFocus } from "./ModalDialog.jsx";

const PROGRESS_STEP = 5;

// 5の倍数でない値は step="any" で正確に表示する。常に5刻みだと99.6が
// 既に100を指し、Endや右端のクリックで完了にできない。操作後は5刻みに戻す。
function sliderProgress(current, requested) {
  const nearest = Math.round(requested / PROGRESS_STEP) * PROGRESS_STEP;
  // 小さい移動（矢印キーなど）で丸めが操作方向を逆転させないようにする。
  if (requested > current && nearest < current) return nearest + PROGRESS_STEP;
  if (requested < current && nearest > current) return nearest - PROGRESS_STEP;
  return nearest;
}

/** タスク／マイルストーンの詳細パネル。テーブルの1行に収まらない情報（メモ、後続タスク、
 *  スケジュール計算結果など）をまとめて確認・編集できるモーダル。 */
export function TaskDetailModal({ task, schedule, tasks, resources, sprints, idToNo, noToId, getDependencyPasteText, onUpdate, onEdit, onCommitEdit, onToggleMilestone, onClose, autoScheduleHighlightIds, taskContextRevision, initialOccurrenceDate }) {
  const { t, fmtDate, fmtMonthDay } = useI18n();
  const viewportStyle = useVisualViewport();
  const panel = useDialogFocus(task?.id);
  const progressLabelId = React.useId();
  const assigneeInputId = React.useId();
  const sprintGroup = React.useRef(null);
  const assigneeOptions = React.useMemo(() => resourceChoices(resources, t), [resources, t]);
  const sprintOptions = React.useMemo(() => sprintChoices(sprints, t), [sprints, t]);
  useEffect(() => {
    function onKey(e) { if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) onClose(); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  if (!task) return null;
  const isSummary = task.hasChildren;
  const progress = task.progress || 0;
  const sched = schedule.get(task.id);
  const recurring = isRecurringTask(task);
  const { missing } = splitSprintAssignments(sprints, task.sprintIds);
  const missingAssignee = task.assigneeId && !resources.some(r => r.id === task.assigneeId);

  const successors = tasks.flatMap(x => {
    const activeDates = new Set(isRecurringTask(x) ? generateOccurrences(x).occurrences.map(o => o.occurrenceDate) : []);
    const refs = [
      ...(x.predecessors || []).map(dep => ({ dep, targetDate: null })),
      ...Object.entries(x.occurrenceOverrides || {}).flatMap(([targetDate, override]) => activeDates.has(targetDate)
        ? (override.predecessors || []).map(dep => ({ dep, targetDate })) : []),
    ];
    return refs.filter(({ dep }) => dep.id === task.id).map(({ dep, targetDate }) => ({
      id: JSON.stringify([x.id, targetDate, dependencyKey(dep)]), taskId: x.id, occurrenceDate: targetDate, name: x.name, wbsNo: idToNo[x.id] || "",
      label: `${dep.occurrenceDate ? `@${dep.occurrenceDate} ` : ""}${formatDepLabel(dep)}${targetDate ? ` → @${targetDate}` : ""}`,
    }));
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4" style={viewportStyle} onClick={onClose}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label={task.name} className={"bg-white rounded-xl shadow-2xl w-full max-h-full overflow-y-auto " + (recurring ? "max-w-2xl" : "max-w-lg")} onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key === "Enter" && e.target.tagName === "INPUT" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            e.target.blur();
          }
        }}>
        <div className={"flex items-center justify-between px-4 py-3 border-b border-slate-100 sticky top-0 bg-white rounded-t-xl" + (recurring ? " z-20" : "")}>
          <div className="flex items-center gap-2 text-xs text-slate-400 font-mono">
            <span>WBS {task.wbsNo}</span>
            {!isSummary && task.milestone && <Diamond size={11} className="text-amber-500" fill="#F59E0B" />}
            {isSummary && <span className="text-slate-400">{t("taskDetail.groupBadge")}</span>}
          </div>
          <button onClick={onClose} aria-label={t("common.close")} className="text-slate-400 hover:text-slate-700"><X size={16} /></button>
        </div>

        <div className="p-4 space-y-4">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.name")}</label>
            <input value={task.name} onChange={e => onEdit("name", { name: e.target.value })}
              className="w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm outline-hidden focus:border-indigo-400" />
          </div>

          {!isSummary && (
            <button onClick={onToggleMilestone} disabled={recurring} title={recurring ? t("recurrence.cannotConvert") : undefined}
              className="w-full flex items-center justify-between bg-slate-50 hover:bg-slate-100 rounded-md px-3 py-2 transition-colors">
              <span className="text-xs text-slate-500">{t("taskDetail.kind")}</span>
              <span className="flex items-center gap-1.5 text-xs font-medium text-indigo-600">
                {task.milestone ? <Diamond size={12} fill="#F59E0B" className="text-amber-500" /> : null}
                {task.milestone ? t("taskDetail.kindMilestone") : t("taskDetail.kindTask")}
              </span>
            </button>
          )}

          {!isSummary && task.milestone && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.dueDate")}</label>
                <ScheduleDateInput value={task.milestoneMode === "fixed" ? (task.fixedDate || "") : (sched?.schedStart || "")}
                  onChange={e => onEdit("startDate", { fixedDate: e.target.value, startDate: e.target.value })}
                  className={"w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm font-mono outline-hidden focus:border-indigo-400 " + (autoScheduleHighlightIds.has(task.id) ? "font-bold" : "")} />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.mode")}</label>
                <select value={task.milestoneMode || "flexible"} onChange={e => onUpdate({ milestoneMode: e.target.value })}
                  className="w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm outline-hidden focus:border-indigo-400">
                  <option value="flexible">{t("taskDetail.modeFlexible")}</option>
                  <option value="fixed">{t("taskDetail.modeFixed")}</option>
                </select>
              </div>
            </div>
          )}

          {!isSummary && !task.milestone && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.startDate")}</label>
                <ScheduleDateInput value={task.startDate || ""} readOnly={recurring} title={recurring ? t("recurrence.editOrigin") : undefined} onChange={e => onEdit("startDate", { startDate: e.target.value })}
                  className={"w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm font-mono outline-hidden focus:border-indigo-400 " + (autoScheduleHighlightIds.has(task.id) ? "font-bold" : "")} />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.duration")}</label>
                <input type="number" aria-label={t("taskDetail.duration")} min={0} max={recurring ? MAX_RECURRENCE_SPAN_DAYS : undefined} step={0.5} value={task.duration}
                  onChange={e => onEdit("duration", { duration: effortHundredths(Number(e.target.value)) / 100 })}
                  className="w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm font-mono outline-hidden focus:border-indigo-400" />
              </div>
            </div>
          )}

          {!isSummary && !task.milestone && <RecurrenceEditor key={`${task.id}:${taskContextRevision}`} task={task} schedule={sched} idToNo={idToNo} noToId={noToId} onUpdate={onUpdate} initialOccurrenceDate={initialOccurrenceDate} />}

          {!isSummary && (
            <div>
              <label htmlFor={assigneeInputId} className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.assignee")}</label>
              <select id={assigneeInputId} value={task.assigneeId || ""} onChange={e => onUpdate({ assigneeId: e.target.value || null })}
                className="w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm outline-hidden focus:border-indigo-400">
                <option value="">{t("taskDetail.unassigned")}</option>
                {missingAssignee && <option disabled value={task.assigneeId}>{t("wbs.missingAssignment", { id: task.assigneeId })}</option>}
                {resources.map(r => <option key={r.id} value={r.id}>{assigneeOptions.get(r.id).label}</option>)}
              </select>
            </div>
          )}

          {!isSummary && (
            <div role="group" aria-label={t("taskDetail.sprints")} tabIndex={-1} ref={sprintGroup}>
              <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.sprints")}</label>
              {!missing.length && sprints.length === 0 ? (
                <div className="text-xs text-slate-400">{t("taskDetail.noSprints")}</div>
              ) : (
                <div className="border border-slate-200 rounded-md divide-y divide-slate-100 max-h-40 overflow-y-auto">
                  <MissingSprintButtons missing={missing} onRemove={id => {
                    onUpdate({ sprintIds: task.sprintIds.filter(x => x !== id) });
                    sprintGroup.current.focus({ preventScroll: true });
                  }} />
                  {sprints.map(sp => {
                    const checked = (task.sprintIds || []).includes(sp.id);
                    const choice = sprintOptions.get(sp.id);
                    return (
                      <label key={sp.id} className="flex items-center gap-2 px-2.5 py-1.5 text-sm cursor-pointer hover:bg-slate-50">
                        <input type="checkbox" checked={checked} onChange={e => {
                          const cur = task.sprintIds || [];
                          const next = e.target.checked ? [...cur, sp.id] : cur.filter(id => id !== sp.id);
                          onUpdate({ sprintIds: next });
                        }} />
                        <span>
                          {choice.label}
                          {!choice.detail && sp.startDate && sp.endDate && (
                            <span className="text-slate-400">{t("taskDetail.sprintRange", { start: fmtMonthDay(sp.startDate), end: fmtMonthDay(sp.endDate) })}</span>
                          )}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div>
            <label id={progressLabelId} className="block text-[11px] text-slate-500 mb-1">
              {recurring ? t("recurrence.aggregateProgress") : !isSummary && task.milestone ? t("common.done") : t("taskDetail.progress")}
              {isSummary && <span className="text-slate-400 font-normal">{t("taskDetail.progressSummaryNote")}</span>}
            </label>
            {recurring ? (
              <div><p className="text-sm font-mono text-slate-600">{sched?.recurrenceMetadata?.activeOccurrenceCount ? `${sched.progress}%` : "—"}</p><p className="mt-1 text-[11px] text-slate-500">{t("recurrence.aggregateNote")}</p></div>
            ) : isSummary ? (
              <div className="w-full border border-slate-100 bg-slate-50 rounded-md px-2.5 py-1.5 text-sm font-mono text-slate-500">{sched?.progress ?? 0}%</div>
            ) : task.milestone ? (
              <label className="flex items-center gap-2 text-sm text-slate-600">
                <MilestoneProgress progress={progress}
                  onChange={e => onUpdate({ progress: e.target.checked ? 100 : 0 })} />
                {t("taskDetail.completed")}
              </label>
            ) : (
              <div className="flex items-center gap-2">
                <input type="range" aria-labelledby={progressLabelId} aria-valuetext={progress + "%"} onPointerUp={onCommitEdit} onKeyUp={onCommitEdit}
                  min={0} max={100} step={progress % PROGRESS_STEP === 0 ? PROGRESS_STEP : "any"} value={progress}
                  onChange={e => onEdit("progress", { progress: sliderProgress(progress, e.target.valueAsNumber) })}
                  className="flex-1" />
                <div className="flex items-center gap-0.5 w-16 shrink-0">
                  <input type="number" aria-labelledby={progressLabelId} aria-valuetext={progress + "%"} min={0} max={100} step="any" value={progress}
                    onChange={e => onEdit("progress", { progress: Math.max(0, Math.min(100, parseFloat(e.target.value || "0"))) })}
                    className="w-full border border-slate-200 rounded-md px-1.5 py-1 text-sm font-mono outline-hidden focus:border-indigo-400" />
                  <span className="text-xs text-slate-400">%</span>
                </div>
              </div>
            )}
          </div>

          <div>
            <label className="block text-[11px] text-slate-500 mb-1">
              {t("taskDetail.predecessors")}
              {isSummary && <span className="text-slate-400 font-normal">{t("taskDetail.predecessorsSummaryNote")}</span>}
            </label>
            <div className="border border-slate-200 rounded-md px-2.5 py-1.5">
              <DepInput key={taskContextRevision} deps={task.predecessors} idToNo={idToNo} noToId={noToId}
                getPasteText={e => getDependencyPasteText?.(e, task)} onChange={d => onUpdate({ predecessors: d })} />
            </div>
            <p className="mt-1 text-[11px] text-slate-500">{t("recurrence.dependencyHelp")}</p>
          </div>

          {successors.length > 0 && (
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.successors")}</label>
              <div className="border border-slate-100 rounded-md divide-y divide-slate-100">
                {successors.map(s => (
                  <div key={s.id} data-successor-task={s.taskId} data-successor-occurrence={s.occurrenceDate || undefined} className="flex items-center justify-between px-2.5 py-1.5 text-xs">
                    <span className="text-slate-600 truncate">{s.wbsNo} {s.name}</span>
                    <span className="font-mono text-slate-400">{s.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="bg-slate-50 rounded-md px-3 py-2.5 grid grid-cols-2 gap-y-1.5 gap-x-3 text-xs">
            <span className="text-slate-400">{t("taskDetail.schedStart")}</span><span className="font-mono text-slate-700">{fmtDate(sched?.schedStart)}</span>
            <span className="text-slate-400">{t("taskDetail.schedFinish")}</span><span className="font-mono text-slate-700">{fmtDate(sched?.schedFinish)}</span>
            {!isSummary && (
              <>
                <span className="text-slate-400">{t("taskDetail.float")}</span>
                <span className={"font-mono " + (sched?.critical ? "text-red-600 font-semibold" : "text-slate-700")}>
                  {t(sched?.critical ? "taskDetail.floatDaysCritical" : "taskDetail.floatDays", { days: String(sched?.float ?? "-") })}
                </span>
              </>
            )}
            {!isSummary && sched?.governed && (
              <>
                <span className="text-slate-400">{t("taskDetail.governed")}</span>
                <span className="text-slate-700">{t("taskDetail.governedDescription")}</span>
              </>
            )}
          </div>

          <div>
            <label className="block text-[11px] text-slate-500 mb-1">{t("taskDetail.notes")}</label>
            <textarea value={task.notes || ""} onChange={e => onEdit("notes", { notes: e.target.value })} rows={3}
              placeholder={t("taskDetail.notesPlaceholder")}
              className="w-full border border-slate-200 rounded-md px-2.5 py-1.5 text-sm outline-hidden focus:border-indigo-400 resize-none" />
          </div>
        </div>

        <div className="flex justify-end px-4 py-3 border-t border-slate-100">
          <IconBtn label={t("common.close")} onClick={onClose} small />
        </div>
      </div>
    </div>
  );
}
