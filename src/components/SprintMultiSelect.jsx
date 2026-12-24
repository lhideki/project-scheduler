import React, { useState, useRef, useEffect } from "react";
import { useI18n } from "./I18nProvider.jsx";
import { splitSprintAssignments } from "../lib/sprints.js";
import { MissingSprintButtons } from "./MissingSprintButtons.jsx";

/** WBS表のスプリント欄用のコンパクトな複数選択ドロップダウン（ボタン＋チェックボックス一覧）。 */
export function SprintMultiSelect({ sprintIds, sprints, options, onChange, inputRef, inputProps, onKeyDown }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  useEffect(() => {
    if (!open) return;
    function onDocPointerDown(e) { if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false); }
    document.addEventListener("mousedown", onDocPointerDown);
    return () => document.removeEventListener("mousedown", onDocPointerDown);
  }, [open]);
  const ids = sprintIds || [];
  const { selected, missing } = splitSprintAssignments(sprints, ids);
  const unavailable = missing.map(id => t("wbs.missingAssignment", { id }));
  const choices = selected.map(sp => options.get(sp.id));
  const names = [...unavailable, ...choices.map(choice => choice.short)];
  const description = [...unavailable, ...choices.map(choice => choice.label)].join("\n");
  const label = names.length ? names.join(", ") : "—";
  function toggle(id) {
    onChange(ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  }
  return (
    <div ref={wrapRef} className="relative"
      onBlur={e => {
        // A click on a checkbox label can briefly clear focus before the checkbox receives it.
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
      onKeyDown={e => {
        if (!open || e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        e.currentTarget.querySelector("button").focus();
      }}>
      <button type="button" ref={inputRef} {...inputProps}
        aria-expanded={open}
        aria-label={inputProps?.["aria-label"] ? `${inputProps["aria-label"]} ${label}` : undefined}
        onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(o => !o); } onKeyDown && onKeyDown(e); }}
        onClick={() => setOpen(o => !o)}
        title={description || t("wbs.sprintSelectTitle")}
        className="w-full text-left bg-transparent outline-hidden text-[11px] truncate hover:bg-slate-100 rounded-sm px-0.5 text-slate-700 focus:bg-indigo-100 focus:ring-1 focus:ring-indigo-300">
        {label}
      </button>
      {open && (
        <div className="absolute z-30 top-full left-0 mt-1 w-44 max-h-56 overflow-y-auto bg-white border border-slate-200 rounded-md shadow-lg py-1"
          onClick={e => e.stopPropagation()}>
          <MissingSprintButtons missing={missing} onRemove={id => {
            onChange(ids.filter(x => x !== id));
            setOpen(false);
            wrapRef.current.querySelector("button").focus();
          }} />
          {!missing.length && sprints.length === 0 && <div className="px-2.5 py-1.5 text-[11px] text-slate-400">{t("wbs.noSprints")}</div>}
          {sprints.map(sp => (
            <label key={sp.id} className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] hover:bg-slate-50 cursor-pointer">
              <input type="checkbox" checked={ids.includes(sp.id)} onChange={() => toggle(sp.id)} />
              <span className="min-w-0">
                <span className="block truncate">{options.get(sp.id).short}</span>
                {options.get(sp.id).detail && <span className="block text-[10px] text-slate-600">{options.get(sp.id).detail}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
