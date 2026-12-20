import { isISODate } from "./projectValidation.js";
import { isRecurringTask } from "./recurrence.js";

// Keep the recorded percentage as a decimal ratio through rounding. For
// example, 7 * 10000 / 8.96 is just below 7812.5 in floating-point arithmetic.
function forecastHundredths(elapsedWorkdays, progress) {
  const [coefficient, exponent = "0"] = String(progress).split("e");
  const [whole, fraction = ""] = coefficient.split(".");
  // Progress is strictly between 0 and 100, so its exponent is never positive.
  const scale = 10n ** BigInt(fraction.length - Number(exponent));
  const percent = BigInt(whole + fraction);
  const numerator = BigInt(elapsedWorkdays) * 10000n * scale;
  return Number((numerator + percent / 2n) / percent);
}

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
    const plannedHundredths = Math.round(plannedDays * 100);
    if (total > calendarDaysLeft || !Number.isSafeInteger(plannedHundredths)) {
      return { ...row, elapsedWorkdays, reason: "out-of-range" };
    }

    // Round once to WBS precision. Derive the difference and the remaining
    // effort from the same displayed total, including at half-hundredths.
    const totalHundredths = forecastHundredths(elapsedWorkdays, progress);
    const forecastTotalDays = totalHundredths / 100;
    const differenceDays = (totalHundredths - plannedHundredths) / 100;
    const forecast = {
      ...row, elapsedWorkdays, forecastTotalDays, differenceDays,
      forecastRemainingDays: (totalHundredths - elapsedWorkdays * 100) / 100,
    };
    if (leveling && task.assigneeId) return { ...forecast, reason: "capacity-review" };
    if (differenceDays <= 0) return { ...forecast, reason: "within-plan" };
    return { ...forecast, recommendedDays: forecastTotalDays, reason: "extension" };
  });
}
