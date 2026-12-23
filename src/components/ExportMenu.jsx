import React, { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Download, ChevronDown } from "lucide-react";
import { useI18n } from "./I18nProvider.jsx";

/* =========================================================================================
   書き出しメニュー（JSON書き出し・共有用HTML書き出し・Mermaidコピーをまとめたドロップダウン）
   ========================================================================================= */
export function ExportMenu({ items }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const menuId = useId();
  const menuRef = useRef(null);

  useLayoutEffect(() => {
    if (!open) return;
    // The toolbar can wrap with Export at the start of a row. Keep the
    // usual right alignment unless it would put actions off the left edge.
    function positionMenu() {
      const menu = menuRef.current;
      const anchor = rootRef.current.getBoundingClientRect();
      menu.style.right = Math.min(0, anchor.right - menu.offsetWidth - 8) + "px";
      menu.style.maxHeight = Math.max(0, window.innerHeight - anchor.bottom - 12) + "px";
      menu.style.overflowY = menu.scrollHeight > menu.clientHeight ? "auto" : "";
    }
    positionMenu();
    window.addEventListener("resize", positionMenu);
    return () => window.removeEventListener("resize", positionMenu);
  }, [open, items]);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(e) {
      if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false);
    }
    function handleKeyDown(e) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <div className="relative" ref={rootRef}>
      <button
        onClick={() => setOpen(v => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-100 transition-colors"
      >
        <Download size={13} />
        <span>{t("header.export")}</span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div
          ref={menuRef}
          role="menu"
          className="absolute right-0 top-full mt-1 w-[min(220px,calc(100vw-16px))] rounded-md border border-slate-200 bg-white shadow-lg py-1 z-50"
        >
          {items.map((item, index) => (
            <button
              key={item.label}
              role="menuitem"
              aria-label={item.description ? item.label : undefined}
              aria-describedby={item.description ? `${menuId}-${index}` : undefined}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-100 text-left"
            >
              {item.icon && <item.icon size={13} className="text-slate-500" />}
              <span>
                {item.label}
                {item.description && <span id={`${menuId}-${index}`} className="block text-[11px] text-slate-500">{item.description}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
