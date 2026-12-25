import React, { useState, useMemo } from "react";
import { Save, RotateCcw, Trash2, ArrowLeftRight } from "lucide-react";
import { toISO, parseISO } from "../lib/calendar.js";
import { indexVersionTasks } from "../lib/versionComparison.js";
import { makeDateScale } from "../dom/pointerDrag.js";
import { IconBtn } from "./IconBtn.jsx";
import { ScrollableTable } from "./ScrollableTable.jsx";
import { useI18n } from "./I18nProvider.jsx";

// Only mount the selected task's dates. A version may contain thousands of occurrences.
function SavedTaskDetails({ taskId, label, versions, versionNames, colors }) {
  const { t, fmtDateCompact } = useI18n();
  const date = iso => iso ? <time dateTime={iso}>{fmtDateCompact(iso)}</time> : t("versions.missingDate");
  return (
    <section aria-label={label} className="sticky left-0 w-[100cqi] bg-slate-50 px-3 text-xs text-slate-700 [overflow-wrap:anywhere]">
      <dl className="divide-y divide-slate-200">
        {versions.map((v, index) => {
          const task = v.tasksById.get(taskId);
          const rows = task?.occurrences?.length ? task.occurrences : [task];
          return (
            <div key={v.id} className="py-2 grid gap-1 @lg:grid-cols-[minmax(8rem,1fr)_3fr]">
              <dt className="font-semibold">
                <span aria-hidden="true" className="inline-block w-2.5 h-2.5 mr-1.5 rounded-xs" style={{ background: colors[index % colors.length] }} />
                {versionNames.get(v.id)}
              </dt>
              <dd>
                {!task ? t("versions.absent") : <>
                  <div className="font-medium">{task.name || t("common.untitledTask")}</div>
                  {rows.map(row => (
                    <div key={row.occurrenceDate || ""} className="flex flex-wrap gap-x-3 gap-y-1 mt-1 tabular-nums">
                      {row.occurrenceDate && <span>{t("recurrence.baselineOccurrence", { date: row.occurrenceDate })}</span>}
                      {row.skipped && <span className="font-medium text-amber-800">{t("recurrence.skipped")}</span>}
                      <span>{t("wbs.columns.start")} {date(row.schedStart)}</span>
                      <span>{t("wbs.columns.finish")} {date(row.schedFinish)}</span>
                    </div>
                  ))}
                </>}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/* =========================================================================================
   12. バージョン管理・比較ビュー
   ========================================================================================= */
export function VersionsView({ versions, versionNames, onSave, onDelete, onRename, onRestore, resources }) {
  const { t, fmtDate, fmtDateTime } = useI18n();
  const [checked, setChecked] = useState([]);
  const [name, setName] = useState("");
  const [expanded, setExpanded] = useState(null);

  function toggle(id) { setChecked(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]); }

  const selected = useMemo(() => versions.filter(v => checked.includes(v.id)).map(v => {
    // 古い履歴はシリーズ全体の日程がなくても各回の日程を持つ。軸と描画で同じバーを使う。
    const tasksById = indexVersionTasks(v);
    const barsById = new Map();
    for (const [id, task] of tasksById) {
      const bars = task?.occurrences ?? [task];
      barsById.set(id, bars.filter(bar => bar?.schedStart && bar.schedFinish));
    }
    return { ...v, tasksById, barsById };
  }), [versions, checked]);
  const allTaskIds = useMemo(() => {
    const map = new Map();
    selected.forEach(v => v.tasks.forEach(x => { if (!map.has(x.id)) map.set(x.id, x.name); }));
    return Array.from(map.entries());
  }, [selected]);

  const { minDate, maxDate } = useMemo(() => {
    let mn = null, mx = null;
    for (const v of selected) {
      for (const bars of v.barsById.values()) {
        for (const bar of bars) {
          if (!mn || bar.schedStart < mn) mn = bar.schedStart;
          if (!mx || bar.schedFinish > mx) mx = bar.schedFinish;
        }
      }
    }
    return { minDate: mn || toISO(new Date()), maxDate: mx || toISO(new Date()) };
  }, [selected]);

  const dayWidth = 8;
  const totalDays = Math.max(1, Math.round((parseISO(maxDate) - parseISO(minDate)) / 86400000) + 3);
  const chartWidth = totalDays * dayWidth;
  const rowHeight = Math.max(26, selected.length * 6 + 6);
  const xOf = makeDateScale(minDate, dayWidth);
  const colors = ["#6366F1", "#F59E0B", "#10B981", "#EC4899", "#0EA5E9", "#8B5CF6"];

  return (
    <div className="h-full overflow-auto p-4 space-y-5">
      <div className="flex items-center gap-2">
        <input value={name} onChange={e => setName(e.target.value)} placeholder={t("versions.namePlaceholder")} aria-label={t("versions.nameLabel")} className="text-xs border border-slate-200 rounded-sm px-2 py-1.5 w-56" />
        <IconBtn icon={Save} label={t("versions.save")} onClick={() => { onSave(name || undefined); setName(""); }} small />
      </div>

      <ScrollableTable label={t("tabs.versions")} hasRows={versions.length > 0}>
        <table className="w-full text-xs max-lg:min-w-[44rem]">
          <thead className="bg-slate-50 text-slate-500">
            <tr>
              <th className="w-8" />
              <th scope="col" id="versions-col-name" className="text-left px-3 py-2 font-medium">{t("versions.columns.name")}</th>
              <th className="text-left px-3 py-2 font-medium">{t("versions.columns.savedAt")}</th>
              <th className="text-left px-3 py-2 font-medium">{t("versions.columns.taskCount")}</th>
              <th className="text-left px-3 py-2 font-medium">{t("versions.columns.finish")}</th>
              <th className="w-24" />
            </tr>
          </thead>
          <tbody>
            {versions.length === 0 && <tr><td colSpan={6} className="text-center text-slate-400 py-6">{t("versions.empty")}</td></tr>}
            {versions.map((v, index) => {
              const label = versionNames.get(v.id);
              const end = v.tasks.reduce((latest, task) => {
                // シリーズの終了日がない旧履歴でも、比較バーと同じ各回から完了予定を補う。
                if (!task.schedFinish && task.occurrences) {
                  return task.occurrences.reduce((max, o) => o.schedFinish > max ? o.schedFinish : max, latest);
                }
                return task.schedFinish > latest ? task.schedFinish : latest;
              }, "");
              return (
                <tr key={v.id} className="border-t border-slate-100">
                  <td className={"px-2 py-1.5" + (label !== v.name ? " whitespace-nowrap" : "")}>
                    <input type="checkbox" checked={checked.includes(v.id)} onChange={() => toggle(v.id)} aria-label={t("versions.compareCheck", { name: label })} />
                    {label !== v.name && <span aria-hidden="true" className="ml-1 text-slate-600">#{index + 1}</span>}
                  </td>
                  <td className="px-3 py-1.5">
                    <input aria-labelledby="versions-col-name"
                      value={v.name}
                      onChange={e => onRename(v.id, e.target.value)}
                      title={t("versions.renameTitle")}
                      className="bg-transparent outline-hidden w-full max-lg:min-w-40 rounded-sm px-1 py-0.5 -mx-1 hover:bg-slate-50 focus:bg-white focus:ring-1 focus:ring-indigo-300"
                    />
                  </td>
                  <td className="px-3 py-1.5 font-mono text-slate-500">{fmtDateTime(v.createdAt)}</td>
                  <td className="px-3 py-1.5 font-mono">{v.tasks.length}</td>
                  <td className="px-3 py-1.5 font-mono">{fmtDate(end)}</td>
                  <td className="px-1">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        onClick={() => onRestore(v.id)}
                        disabled={!v.hasFullSnapshot}
                        title={v.hasFullSnapshot ? t("versions.restoreTitle") : t("versions.restoreUnsupportedTitle")}
                        aria-label={v.hasFullSnapshot ? t("versions.restoreTitle") : t("versions.restoreUnsupportedTitle")}
                        className={"max-lg:p-2 " + (v.hasFullSnapshot ? "text-slate-300 hover:text-indigo-600" : "text-slate-200 cursor-not-allowed")}
                      >
                        <RotateCcw size={13} />
                      </button>
                      <button onClick={() => onDelete(v.id)} title={t("common.delete")} aria-label={t("common.delete")} className="text-slate-300 hover:text-red-500 max-lg:p-2"><Trash2 size={13} /></button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollableTable>

      {selected.length > 0 && (
        <div>
          <div className="flex items-center gap-3 mb-2 flex-wrap">
            <h3 className="text-sm font-semibold text-slate-700 flex items-center gap-1" title={t("wbs.compare.title")}><ArrowLeftRight size={14} />{t("versions.compare")}</h3>
            {selected.map((v, i) => (
              <span key={v.id} className="flex items-center gap-1 text-[11px] text-slate-500">
                <span style={{ width: 10, height: 10, background: colors[i % colors.length], display: "inline-block", borderRadius: 2 }} />{versionNames.get(v.id)}
              </span>
            ))}
          </div>
          <div data-version-chart="" className="@container border border-slate-200 rounded-lg overflow-auto">
            <div className="min-w-full" style={{ width: chartWidth + 220 }}>
              {allTaskIds.map(([id, name], index) => {
                const label = t("versions.inspectTask", { row: String(index + 1), name: name || t("common.untitledTask") });
                return <React.Fragment key={id}>
                  <div data-version-task={id} className="flex items-center border-b border-slate-50" style={{ height: rowHeight }}>
                    <button type="button" aria-expanded={expanded === id} aria-label={label} title={label}
                      onClick={() => setExpanded(expanded === id ? null : id)}
                      className="sticky left-0 w-[220px] shrink-0 h-full bg-white text-left text-xs text-indigo-700 truncate px-2 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-600">
                      <span aria-hidden="true" className="mr-1">{expanded === id ? "▾" : "▸"}</span>
                      {name || t("common.untitledTask")}
                    </button>
                    <svg aria-hidden="true" width={chartWidth} height={rowHeight}>
                      {selected.map((v, vi) => {
                        const y = 4 + vi * 6;
                        return v.barsById.get(id)?.map(occurrence => {
                          const x1 = xOf(occurrence.schedStart), x2 = xOf(occurrence.schedFinish) + dayWidth;
                          return <rect key={`${v.id}:${occurrence.occurrenceDate || ""}`} data-version-id={v.id}
                            data-version-occurrence={occurrence.occurrenceDate} x={x1} y={y} width={Math.max(2, x2 - x1)} height={4} fill={colors[vi % colors.length]} opacity={0.9} rx={1}>
                            {occurrence.occurrenceDate && <title>{t("recurrence.baselineOccurrence", { date: occurrence.occurrenceDate }) + (occurrence.skipped ? ` (${t("recurrence.skipped")})` : "")}</title>}
                          </rect>;
                        });
                      })}
                    </svg>
                  </div>
                  {expanded === id && <SavedTaskDetails taskId={id} label={label} versions={selected} versionNames={versionNames} colors={colors} />}
                </React.Fragment>;
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
