/* =========================================================================================
   AIエージェント向けスケジューリングエンジンの集約点
   ------------------------------------------------------------------------------------------
   src/lib/ の純粋ロジックを、CLI（src/agent/cli.js）から必要な分だけ再エクスポートする薄い層。
   ここに新しいロジックを書かないこと（ロジックの正は src/lib/、テスト対象も src/lib/）。
   esbuild で .claude/skills/schedule-adjust/cli.mjs へバンドルする際のエントリの一部。
   ========================================================================================= */

export { toISO, parseISO, buildHolidayMap, makeCalendar } from "../lib/calendar.js";
export {
  runCPM, levelResources, rollupSummaries, deriveProjectStart,
  candidateFromDep, earliestSprintFloor, fixedMilestoneDate, autoScheduleStartDates, computeAutoSchedule, buildDisplaySchedule, displayProjectEnd,
} from "../lib/scheduling.js";
export { idleSegments } from "../lib/workAllocation.js";
export { buildVersionSnapshot, previewVersionImport } from "../lib/versionSnapshot.js";
export { detectSprintConflicts, computeOverlappingSprintIds } from "../lib/sprints.js";
export {
  detectDependencyIssues, findDependencyCycles, findMissingPredecessors,
  DEPENDENCY_ISSUE_CODES, SCHEDULE_DEPENDENCY_ISSUE_CODES,
} from "../lib/dependencyIssues.js";
export {
  normalizeImportedProject, buildProjectExport,
  PROJECT_JSON_SCHEMA, PROJECT_SCHEMA_VERSION,
} from "../lib/exportUtils.js";
export {
  buildFlatList, isGroupId, migrateSprintIds, effectivePredecessors,
} from "../lib/taskTree.js";
export {
  createAppTranslator, formatDependencyIssueMessage, formatProjectIssue, formatLevelWarning,
  formatSprintConflictReason, formatSprintConflictSprintNames,
} from "../lib/i18n.js";

export {
  checkFieldShapes, analyzeIntegrity, findParentCycles, validateProjectData, isISODate,
  projectDependencyIssue, isBlockingProjectIssue,
} from "../lib/projectValidation.js";

export { expandRecurringTasks, occurrenceId, isOccurrenceTask } from "../lib/recurrence.js";
export { forecastEffort } from "../lib/effortForecast.js";
