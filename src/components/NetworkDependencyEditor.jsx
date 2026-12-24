import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { Trash2, X } from "lucide-react";
import { DEP_TYPES } from "../constants.js";
import { useI18n } from "./I18nProvider.jsx";

/** Keep incomplete numeric input local. Undo or Redo can change the committed
 * lag while the editor is open, even if its source and target stay the same. */
export function NetworkDependencyEditor({ edge, label, onUpdate, onRemove, onClose }) {
  const { t } = useI18n();
  const { dep, lx, ly } = edge;
  const lagInput = useRef(null);
  const dirty = useRef(false);
  const errorId = useId();
  const [invalid, setInvalid] = useState(false);

  useLayoutEffect(() => {
    lagInput.current.value = String(dep.lag);
    dirty.current = false;
    setInvalid(false);
  }, [dep.lag]);

  function commitLag(input) {
    if (!dirty.current) return;
    dirty.current = false;
    // WBS dependency text uses signed whole workdays. As before, clearing
    // the field removes the lag. A partial number is not an intentional clear.
    const text = input.value;
    const value = text === "" ? 0 : input.valueAsNumber;
    if (input.validity.badInput || (text && !/^[+-]?\d+$/.test(text)) || !Number.isSafeInteger(value)) {
      setInvalid(true);
      return;
    }
    input.value = String(value);
    setInvalid(false);
    if (value !== dep.lag) onUpdate({ lag: value });
  }

  return (
    <div data-network-edge-editor="true" role="group" aria-label={label}
      style={{ position: "absolute", left: lx + 8, top: ly + 8 }}
      className="bg-white border border-slate-200 rounded-md shadow-lg p-2 flex items-center gap-1 z-20"
      onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        dirty.current = false;
        onClose();
      }}>
      <select autoFocus aria-label={t("network.dependencyType")} value={dep.type}
        onChange={e => onUpdate({ type: e.target.value })}
        className="text-xs border border-slate-200 rounded-sm px-1 py-0.5">
        {DEP_TYPES.map(type => <option key={type} value={type}>{type}</option>)}
      </select>
      <input type="number" step={1} ref={lagInput} defaultValue={dep.lag}
        onChange={() => { dirty.current = true; setInvalid(false); }}
        onBlur={e => commitLag(e.currentTarget)}
        onKeyDown={e => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            commitLag(e.currentTarget);
          }
        }}
        aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
        className="w-16 text-xs border border-slate-200 rounded-sm px-1 py-0.5 font-mono"
        title={t("network.lagTitle")} aria-label={t("network.lagTitle")} />
      {invalid && <div role="alert" id={errorId}
        className="absolute left-0 top-full w-56 text-xs bg-red-50 text-red-900 p-2">
        {t("network.invalidLag")}
      </div>}
      <button type="button" onClick={onRemove} title={t("network.removeEdge")} aria-label={t("network.removeEdge")} className="text-red-500 hover:text-red-700"><Trash2 size={13} /></button>
      <button type="button" onClick={onClose} title={t("common.close")} aria-label={t("common.close")} className="text-slate-400 hover:text-slate-700"><X size={13} /></button>
    </div>
  );
}
