import React, { useLayoutEffect, useRef } from "react";

// All four panels start with Cancel or Close and end with a button. Leave
// their inner tab order (including task and occurrence fields) to the browser.
export function useDialogFocus(focusKey) {
  const panel = useRef(null);
  useLayoutEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    const opener = document.activeElement;
    const focusFirst = () => dialog.querySelector("button:enabled")?.focus({ preventScroll: true });

    function keepFocus(event) {
      if (dialog.contains(event.target)) return;
      // An asynchronous import can open a confirmation above task details.
      // Only the top panel may redirect focus.
      const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
      if (dialogs[dialogs.length - 1] === dialog) focusFirst();
    }
    function wrapTab(event) {
      if (event.key !== "Tab" || event.isComposing || event.keyCode === 229) return;
      const buttons = dialog.querySelectorAll("button:enabled");
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.target === dialog || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }

    focusFirst();
    dialog.addEventListener("keydown", wrapTab);
    document.addEventListener("focusin", keepFocus);
    return () => {
      dialog.removeEventListener("keydown", wrapTab);
      document.removeEventListener("focusin", keepFocus);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [focusKey]);
  return panel;
}

// Reset focus when a slow file read replaces a different confirmation.
// Keep task editing shortcuts in the separate editable TaskDetailModal.
export function ModalDialog({ labelledBy, className, onClose, focusKey, children }) {
  const panel = useDialogFocus(focusKey);
  function handleKey(event) {
    event.stopPropagation(); // In particular, do not undo background tasks.
    if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      onClose();
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-backdrop p-4" onClick={onClose}>
      <div ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={labelledBy}
        className={className} onClick={event => event.stopPropagation()} onKeyDown={handleKey}>
        {children}
      </div>
    </div>
  );
}
