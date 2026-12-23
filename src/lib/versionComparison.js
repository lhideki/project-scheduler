import { parseISO } from "./calendar.js";

// WBS numbers, names and moved dates are display values. Even old comparison-only
// snapshots have task IDs. An ambiguous key must never pick a row by array order.
function uniqueBy(items, key) {
  const index = new Map();
  for (const item of items) {
    const value = item[key];
    if (value) index.set(value, index.has(value) ? null : item);
  }
  return index;
}

export function indexVersionTasks(version) {
  return uniqueBy(version.tasks, "id");
}

const hasDates = row => !!(row?.schedStart && row.schedFinish);
const finishDelta = (current, saved) => Math.round((parseISO(current.schedFinish) - parseISO(saved.schedFinish)) / 86400000);

function matchRow(current, saved) {
  if (!saved || !current) return null;
  if (!current.occurrences && !saved.occurrences) {
    return hasDates(current) && hasDates(saved) ? { saved, diffDays: finishDelta(current, saved) } : null;
  }
  if (!current.occurrences || !saved.occurrences) return null;

  // Both lists belong to the same series ID. Overrides and skips retain the
  // original occurrenceDate even if two instances move to the same day.
  const byDate = uniqueBy(saved.occurrences, "occurrenceDate");
  const occurrences = new Map();
  for (const [date, occurrence] of uniqueBy(current.occurrences, "occurrenceDate")) {
    const baseline = byDate.get(date);
    if (hasDates(occurrence) && hasDates(baseline)) {
      occurrences.set(date, { saved: baseline, diffDays: finishDelta(occurrence, baseline) });
    }
  }
  if (!occurrences.size) return null;
  // A changed rule can leave only a subset in common. Comparing the two whole
  // series in that case would include dates that have no counterpart.
  const partial = occurrences.size !== current.occurrences.length || occurrences.size !== saved.occurrences.length
    || !hasDates(current) || !hasDates(saved);
  return { saved, occurrences, partial, diffDays: partial ? null : finishDelta(current, saved) };
}

/** Read-only view shared by the WBS rows, chart and PNG. An absent ID is new;
 * a present ID with a null match has no comparable schedule. */
export function compareVersion(version, schedule) {
  const rows = new Map();
  let start = null, finish = null;
  function include(row) {
    if (!start || row.schedStart < start) start = row.schedStart;
    if (!finish || row.schedFinish > finish) finish = row.schedFinish;
  }
  for (const [id, saved] of indexVersionTasks(version)) {
    if (!schedule.has(id)) continue;
    const match = matchRow(schedule.get(id), saved);
    rows.set(id, match);
    if (match?.occurrences) match.occurrences.forEach(pair => include(pair.saved));
    else if (match) include(match.saved);
  }
  // Current resources can be renamed, deleted or reuse the same IDs. A
  // comparison-only snapshot may have no record of the original names.
  const resourcesById = uniqueBy(version.rawResources || [], "id");
  return { rows, start, finish, resourcesById };
}
