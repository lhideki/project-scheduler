import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { useI18n } from "./I18nProvider.jsx";

// Only an overflowing table needs a horizontal scroll hint and a keyboard stop.
// Measure the table separately so the hint cannot keep itself visible.
export function ScrollableTable({ label, hasRows, children }) {
  const { t } = useI18n();
  const hintId = useId();
  const wrapper = useRef(null);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const el = wrapper.current;
    const table = el.querySelector("table");
    const measure = () => setOverflow(table.offsetWidth > el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);
  const scrollable = hasRows && overflow;
  return (
    <div ref={wrapper} className="border border-slate-200 rounded-lg overflow-x-auto focus-visible:outline-indigo-600"
      role={scrollable ? "region" : undefined} tabIndex={scrollable ? 0 : undefined}
      aria-label={scrollable ? label : undefined} aria-describedby={scrollable ? hintId : undefined}>
      {scrollable && (
        <p id={hintId} className="sticky left-0 px-3 py-1 text-[11px] text-slate-600 bg-slate-50">
          <span aria-hidden="true">↔ </span>{t("common.scrollTable")}
        </p>
      )}
      {children}
    </div>
  );
}
