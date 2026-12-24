import React from "react";
import { useI18n } from "./I18nProvider.jsx";

// Converting a task to a milestone preserves its progress, as do older plans
// and row pastes. The native checkbox still commits only 0 or 100 on change.
export function MilestoneProgress({ progress = 0, ref, title, ...props }) {
  const { t } = useI18n();
  const partial = progress > 0 && progress < 100;
  const label = partial ? t("common.partialProgress", { progress: String(progress) }) : undefined;
  return (
    <>
      <input {...props} type="checkbox" checked={progress >= 100} title={label || title} aria-description={label}
        ref={el => {
          if (el) el.indeterminate = partial;
          if (typeof ref === "function") return ref(el);
          if (ref) ref.current = el;
        }} />
      {partial && (
        <span aria-hidden="true" title={label} style={{ maxWidth: "calc(100% - 16px)" }}
          className="inline-block align-middle truncate ml-0.5 text-[10px] tabular-nums">
          {progress}%
        </span>
      )}
    </>
  );
}
