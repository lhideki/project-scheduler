import React, { useRef, useState } from "react";
import { isISODate } from "../lib/projectValidation.js";
import { useI18n } from "./I18nProvider.jsx";

// Chromium emits 0002, 0020, 0202, 2028 while typing 2028 in a populated
// date. Keep intermediate years local: even one would span millennia on the
// Gantt. Picked dates, explicit clears and existing ISO years stay supported.
export function ScheduleDateInput({ value = "", onChange, onKeyDown, onBlur, ...props }) {
  const { t } = useI18n();
  const digits = useRef("");
  const [draft, setDraft] = useState(null);
  const pending = draft !== null && draft.original === value;
  function change(e) {
    const input = e.currentTarget;
    const next = input.value;
    const paddedYear = next.startsWith("0") && next.slice(0, 4) !== value.slice(0, 4)
      && digits.current && digits.current !== next.slice(0, 4);
    if ((next && !isISODate(next)) || paddedYear || (digits.current && input.validity.badInput)) {
      setDraft({ original: value, text: next });
      return;
    }
    setDraft(null);
    if (next !== value) onChange(e);
  }
  return (
    <input {...props} type="date" value={pending ? draft.text : value}
      aria-invalid={pending || undefined}
      title={pending ? t("common.completeYear") : props.title}
      onPointerDown={() => { digits.current = ""; }}
      onKeyDown={e => {
        digits.current = /^[0-9]$/.test(e.key) ? (digits.current + e.key).slice(-4) : "";
        onKeyDown?.(e);
      }}
      onChange={change}
      onBlur={e => {
        digits.current = "";
        setDraft(null);
        onBlur?.(e);
      }} />
  );
}
