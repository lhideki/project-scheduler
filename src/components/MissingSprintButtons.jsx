import React from "react";
import { useI18n } from "./I18nProvider.jsx";

export function MissingSprintButtons({ missing, onRemove }) {
  const { t } = useI18n();
  return missing.map(id => (
    <button type="button" key={id} onClick={() => onRemove(id)}
      className="block w-full text-left text-xs wrap-anywhere px-2.5 py-1.5 text-amber-900 bg-amber-50 hover:underline focus:underline">
      {t("wbs.removeMissingSprint", { id })}
    </button>
  ));
}
