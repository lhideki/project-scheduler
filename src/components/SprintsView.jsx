import React, { useMemo } from "react";
import { ScheduleDateInput } from "./ScheduleDateInput.jsx";
import { Plus, Trash2, AlertTriangle } from "lucide-react";
import { uid } from "../lib/taskTree.js";
import { toISO, parseISO, cal_addDaysISO } from "../lib/calendar.js";
import { computeOverlappingSprintIds, sprintColorForId } from "../lib/sprints.js";
import { sprintChoices } from "../lib/assignmentChoices.js";
import { makeDateScale } from "../dom/pointerDrag.js";
import { IconBtn } from "./IconBtn.jsx";
import { ScrollableTable } from "./ScrollableTable.jsx";
import { useI18n } from "./I18nProvider.jsx";

/* =========================================================================================
   11. スプリント ビュー
   ========================================================================================= */
export function SprintsView({ sprints, setSprints, removeSprint, tasks, requestConfirm }) {
  const { t, fmtMonthDay } = useI18n();
  const sprintOptions = useMemo(() => sprintChoices(sprints, t), [sprints, t]);
  function update(id, patch) { setSprints(prev => prev.map(s => (s.id === id ? { ...s, ...patch } : s))); }
  function add() {
    const id = uid("sprint");
    const today = toISO(new Date());
    setSprints(prev => [
      ...prev,
      { id, name: `Sprint ${prev.length + 1}`, theme: "", startDate: today, endDate: cal_addDaysISO(today, 6), order: prev.length },
    ]);
  }
  function remove(id) {
    const choice = sprintOptions.get(id);
    const prompt = t("sprints.confirmDelete");
    requestConfirm(choice.detail ? prompt + "\n\n" + choice.label : prompt, () => removeSprint(id), t("common.deleteConfirm"));
  }

  const taskCountOf = useMemo(() => {
    const m = new Map();
    tasks.forEach(task => (task.sprintIds || []).forEach(id => m.set(id, (m.get(id) || 0) + 1)));
    return m;
  }, [tasks]);

  const overlapIds = useMemo(() => computeOverlappingSprintIds(sprints), [sprints]);

  // タイムライン表示用のスケール（全スプリントの最短開始日〜最長終了日を1本の軸にする）。
  const { minDate, maxDate } = useMemo(() => {
    const withDates = sprints.filter(s => s.startDate && s.endDate);
    if (!withDates.length) return { minDate: null, maxDate: null };
    let mn = withDates[0].startDate, mx = withDates[0].endDate;
    withDates.forEach(s => { if (s.startDate < mn) mn = s.startDate; if (s.endDate > mx) mx = s.endDate; });
    return { minDate: mn, maxDate: mx };
  }, [sprints]);
  const dayWidth = 10;
  const totalDays = minDate ? Math.max(1, Math.round((parseISO(maxDate) - parseISO(minDate)) / 86400000) + 1) : 0;
  const timelineWidth = totalDays * dayWidth;
  const xOf = makeDateScale(minDate, dayWidth);

  return (
    <div className="h-full overflow-auto p-4 space-y-6">
      {overlapIds.size > 0 && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 text-xs px-3 py-2 rounded-lg flex items-center gap-2">
          <AlertTriangle size={13} className="shrink-0" />
          {t("sprints.overlapWarning")}
        </div>
      )}

      <div>
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-sm font-semibold text-slate-700">{t("sprints.title")}</h3>
          <IconBtn icon={Plus} label={t("sprints.add")} onClick={add} small />
        </div>
        <ScrollableTable label={t("sprints.title")} hasRows={sprints.length > 0}>
          <table className="w-full text-xs max-lg:min-w-[48rem]">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th scope="col" id="sprints-col-name" className="text-left px-3 py-2 font-medium w-32">{t("sprints.columns.name")}</th>
                <th scope="col" id="sprints-col-theme" className="text-left px-3 py-2 font-medium">{t("sprints.columns.theme")}</th>
                <th scope="col" id="sprints-col-start" className="text-left px-3 py-2 font-medium w-32">{t("sprints.columns.start")}</th>
                <th scope="col" id="sprints-col-end" className="text-left px-3 py-2 font-medium w-32">{t("sprints.columns.end")}</th>
                <th className="text-left px-3 py-2 font-medium w-20">{t("sprints.columns.taskCount")}</th>
                <th className="w-10" />
              </tr>
            </thead>
            <tbody>
              {sprints.length === 0 && <tr><td colSpan={6} className="text-center text-slate-400 py-6">{t("sprints.empty")}</td></tr>}
              {sprints.map(sp => {
                const overlapping = overlapIds.has(sp.id);
                const invalidRange = sp.startDate && sp.endDate && sp.startDate > sp.endDate;
                return (
                  <tr key={sp.id} className={"border-t border-slate-100" + (overlapping || invalidRange ? " bg-amber-50/60" : "")}>
                    <td className="px-3 py-1.5">
                      <input aria-labelledby="sprints-col-name" title={sp.name} value={sp.name} onChange={e => update(sp.id, { name: e.target.value })}
                        className="bg-transparent outline-hidden w-full font-medium max-lg:min-w-40 focus:ring-1 focus:ring-indigo-400" />
                    </td>
                    <td className="px-3 py-1.5">
                      <input aria-labelledby="sprints-col-theme" title={sp.theme} value={sp.theme || ""} onChange={e => update(sp.id, { theme: e.target.value })}
                        placeholder={t("sprints.themePlaceholder")}
                        className="bg-transparent outline-hidden w-full placeholder-slate-300 max-lg:min-w-40 focus:ring-1 focus:ring-indigo-400" />
                    </td>
                    <td className="px-3 py-1.5">
                      <ScheduleDateInput value={sp.startDate || ""} onChange={e => update(sp.id, { startDate: e.target.value })}
                        aria-labelledby="sprints-col-start" className="bg-transparent outline-hidden w-full font-mono focus:ring-1 focus:ring-indigo-400" />
                    </td>
                    <td className="px-3 py-1.5">
                      <div className="flex items-center gap-1">
                        <ScheduleDateInput value={sp.endDate || ""} onChange={e => update(sp.id, { endDate: e.target.value })}
                          aria-labelledby="sprints-col-end" className="bg-transparent outline-hidden w-full font-mono focus:ring-1 focus:ring-indigo-400" />
                        {(overlapping || invalidRange) && (
                          <span
                            title={invalidRange ? t("sprints.invalidRange") : t("sprints.overlapping")}
                            role="img"
                            aria-label={invalidRange ? t("sprints.invalidRange") : t("sprints.overlapping")}
                          >
                            <AlertTriangle size={12} className="text-amber-500 shrink-0" />
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 font-mono text-slate-500">{t("sprints.taskCount", { count: taskCountOf.get(sp.id) || 0 })}</td>
                    <td className="px-1"><button onClick={() => remove(sp.id)} title={t("common.delete")} aria-label={t("common.delete")} aria-description={sprintOptions.get(sp.id).label} className="text-slate-300 hover:text-red-500 max-lg:p-2"><Trash2 size={13} /></button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTable>
        <p className="text-[11px] text-slate-400 mt-1">{t("sprints.note")}</p>
      </div>

      {sprints.length > 0 && minDate && (
        <div>
          <h3 className="text-sm font-semibold text-slate-700 mb-2">{t("sprints.timeline")}</h3>
          <div className="border border-slate-200 rounded-lg p-3 overflow-x-auto">
            <div style={{ marginLeft: 100, width: timelineWidth, display: "flex", justifyContent: "space-between" }} className="text-[9px] font-mono text-slate-400 pb-1 border-b border-slate-100 mb-1">
              <span>{fmtMonthDay(minDate)}</span>
              <span>{fmtMonthDay(maxDate)}</span>
            </div>
            {sprints.map(sp => {
              if (!sp.startDate || !sp.endDate || sp.startDate > sp.endDate) return null;
              const c = sprintColorForId(sp.id);
              const x = xOf(sp.startDate), w = Math.max(2, xOf(sp.endDate) + dayWidth - x);
              return (
                <div key={sp.id} className="flex items-center" style={{ height: 26 }}>
                  <div style={{ width: 100, color: c.text }} className="text-[11px] shrink-0 truncate font-medium">{sprintOptions.get(sp.id).short}</div>
                  <div style={{ position: "relative", width: timelineWidth, height: 18, background: "#F8FAFC", borderRadius: 4, flexShrink: 0 }}>
                    <div title={sp.theme || sprintOptions.get(sp.id).label} style={{ position: "absolute", left: x, width: w, top: 0, height: 18, background: c.band, border: `1px solid ${c.tagBorder}`, borderRadius: 4 }} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
