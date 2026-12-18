import { isISODate } from "./projectValidation.js";
import { isRecurringTask } from "./recurrence.js";

// Match the precision accepted by the WBS effort field.
const roundDays = value => Math.round(value * 100) / 100;

/**
 * Read-only linear extrapolation through the end of asOf. This assumes one
 * person-day per project working day, not actual time tracking. Only saved
 * starts are evidence of a start. Never substitute a calculated start or today.
 */
export function forecastEffort(tasks, asOf, cal, { leveling = false } = {}) {
  if (!isISODate(asOf)) throw new RangeError("Invalid forecast date");
  const parents = new Set(tasks.map(task => task.parentId));
  const elapsedByStart = new Map();
  return tasks.map(task => {
    const { id, name, startDate, duration: plannedDays, progress } = task;
    const row = { id, name, startDate, plannedDays, progress, recommendedDays: null };
    if (parents.has(id)) return { ...row, reason: "group" };
    if (task.milestone) return { ...row, reason: "milestone" };
    if (isRecurringTask(task)) return { ...row, reason: "recurring" };
    if (!Number.isFinite(progress)) return { ...row, reason: "missing-progress" };
    if (progress <= 0) return { ...row, reason: "not-started" };
    if (progress >= 100) return { ...row, reason: "completed" };
    if (!(plannedDays > 0)) return { ...row, reason: "no-effort" };
    if (!isISODate(startDate)) return { ...row, reason: "missing-start" };
    if (startDate > asOf) return { ...row, reason: "future-start" };

    // workdaysBetween excludes the start and includes the end.
    if (!elapsedByStart.has(startDate)) {
      elapsedByStart.set(startDate, cal.workdaysBetween(startDate, asOf) + Number(cal.isWorkdayStr(startDate)));
    }
    const elapsedWorkdays = elapsedByStart.get(startDate);
    if (!elapsedWorkdays) return { ...row, reason: "no-workdays" };

    const total = elapsedWorkdays * 100 / progress;
    // A tiny progress fraction can overflow or exceed even the number of
    // calendar days expressible by the four-digit dates used in a plan.
    const calendarDaysLeft = (Date.parse("9999-12-31") - Date.parse(startDate)) / 86400000 + 1;
    if (total > calendarDaysLeft) return { ...row, elapsedWorkdays, reason: "out-of-range" };

    const forecastTotalDays = roundDays(total);
    const differenceDays = roundDays(total - plannedDays);
    const forecast = {
      ...row, elapsedWorkdays, forecastTotalDays, forecastRemainingDays: roundDays(total - elapsedWorkdays),
      differenceDays,
    };
    if (leveling && task.assigneeId) return { ...forecast, reason: "capacity-review" };
    if (differenceDays <= 0) return { ...forecast, reason: "within-plan" };
    return { ...forecast, recommendedDays: forecastTotalDays, reason: "extension" };
  });
}
