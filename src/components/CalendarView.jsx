import React, { useMemo } from "react";
import { toISO } from "../lib/calendar.js";
import { CalendarExceptionsEditor } from "./CalendarExceptionsEditor.jsx";
import { useI18n } from "./I18nProvider.jsx";

/* =========================================================================================
   カレンダー編集ビュー（WBS/ガント等と同じレベルのタブ）
   ------------------------------------------------------------------------------------------
   カレンダー（休日・稼働日の上書き）の編集（CalendarExceptionsEditor）と、参考用の自動計算祝日一覧を表示する。
   計算ロジックは src/lib/calendar.js（makeCalendar）が持つ。
   ========================================================================================= */
export function CalendarView({ calendarExceptions, setCalendarExceptions, cal, requestConfirm }) {
  const { t, fmtDate, fmtWeekday } = useI18n();
  // 予定の基準年が今日から離れていても、稼働日判定と同じ祝日を表示する。
  const today = toISO(new Date());
  const upcomingHolidays = useMemo(() => cal.upcomingNationalHolidays(today, 12), [cal, today]);

  return (
    <div className="h-full overflow-auto p-4">
      <div className="max-w-3xl space-y-8">
        <CalendarExceptionsEditor
          exceptions={calendarExceptions}
          setExceptions={setCalendarExceptions}
          cal={cal}
          requestConfirm={requestConfirm}
        />

        <div>
          <h3 className="text-sm font-semibold text-slate-700 mb-2">{t("calendar.upcoming.title")}</h3>
          {upcomingHolidays.length === 0 ? (
            <p className="text-xs text-slate-400">{t("calendar.upcoming.empty")}</p>
          ) : (
            <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
              {upcomingHolidays.map(([date, name]) => (
                <div key={date} className="flex items-center gap-3 px-3 py-1.5 text-xs">
                  <span className="font-mono text-slate-500 min-w-[8rem]">{fmtDate(date)}{t("calendar.weekdaySuffix", { weekday: fmtWeekday(date) })}</span>
                  <span className="text-slate-700">{name}</span>
                </div>
              ))}
            </div>
          )}
          <p className="text-[11px] text-slate-400 mt-1">
            {t("calendar.upcoming.note")}
          </p>
        </div>
      </div>
    </div>
  );
}
