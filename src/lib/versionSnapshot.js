import { buildFlatList, migrateSprintIds, uid } from "./taskTree.js";

const cloneJSON = value => JSON.parse(JSON.stringify(value));

/** Capture the comparison schedule and its complete calculation inputs in UI/CLI alike. */
export function buildVersionSnapshot(data, schedule, name) {
  // Always number the fully expanded WBS so comparisons do not depend on UI folding.
  const tasks = buildFlatList(data.tasks, new Set()).map(task => {
    const result = schedule.get(task.id) || {};
    return {
      id: task.id, name: task.name, level: task.level, wbsNo: task.wbsNo, hasChildren: task.hasChildren,
      schedStart: result.schedStart || undefined, schedFinish: result.schedFinish || undefined, critical: !!result.critical,
      milestone: !!task.milestone, duration: typeof task.duration === "number" ? task.duration : null,
      assigneeId: task.assigneeId || null,
      progress: typeof result.progress === "number" ? result.progress : 0,
      ...(result.occurrences ? { occurrences: result.occurrences.map(occurrence => ({
        occurrenceDate: occurrence.occurrenceDate, schedStart: occurrence.schedStart, schedFinish: occurrence.schedFinish,
        progress: typeof occurrence.progress === "number" ? occurrence.progress : (task.progress || 0), skipped: occurrence.skipped === true,
      })) } : {}),
    };
  });
  return {
    id: uid("v"), name, createdAt: Date.now(), tasks, hasWbsInfo: true,
    rawTasks: cloneJSON(data.tasks),
    rawResources: cloneJSON(data.resources || []),
    rawSprints: cloneJSON(data.sprints || []),
    rawCalendarExceptions: cloneJSON(data.calendarExceptions || []),
    rawLevelingOn: !!data.levelingOn,
    hasFullSnapshot: true,
  };
}

/** Raw collections, not a claimed flag, distinguish restorable from comparison-only versions. */
export function hasFullVersionSnapshot(version) {
  return !!version && ["rawTasks", "rawResources", "rawSprints"].every(key => Array.isArray(version[key]));
}

/**
 * Preview the same ID-based merge as prepareProjectImport, using the actual
 * restore data in each snapshot. A file can contain comparison-only versions.
 */
export function previewVersionImport(current, incoming) {
  const byId = new Map(incoming.map(version => [version.id, version]));
  let kept = 0, replaced = 0, losingRestore = 0;
  for (const version of current) {
    const replacement = byId.get(version.id);
    if (!replacement) { kept++; continue; }
    replaced++;
    if (hasFullVersionSnapshot(version) && !hasFullVersionSnapshot(replacement)) losingRestore++;
  }
  return { kept, replaced, losingRestore };
}

/** Restore validated snapshot data without aliasing it. Legacy versions did not save
 * leveling: preserve the current setting because the original condition is unknown.
 * Callers must reset task history when applying the returned project context. */
export function restoreVersionSnapshot(version, currentLevelingOn = false) {
  if (!hasFullVersionSnapshot(version)) return null;
  return {
    tasks: migrateSprintIds(cloneJSON(version.rawTasks)),
    resources: cloneJSON(version.rawResources),
    sprints: cloneJSON(version.rawSprints),
    calendarExceptions: cloneJSON(version.rawCalendarExceptions || []),
    levelingOn: typeof version.rawLevelingOn === "boolean" ? version.rawLevelingOn : currentLevelingOn,
  };
}
