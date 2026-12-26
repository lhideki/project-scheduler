import { normalizeImportedProject, normalizeProjectVersions } from "./exportUtils.js";
import { migrateSprintIds } from "./taskTree.js";

/** ローカル保存の旧形式のみを現行検証へ渡す。tasks: [] は保存済み計画として扱う。 */
export function normalizeStoredProject(project, versions) {
  const candidate = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    projectName: project.projectName,
    tasks: project.tasks,
    // An old local plan may omit resources. Only a fresh sample owns the sample people.
    resources: project.resources === undefined ? [] : project.resources,
    sprints: project.sprints === undefined ? [] : project.sprints,
    versions,
    levelingOn: project.levelingOn === undefined ? false : project.levelingOn,
    calendarExceptions: project.calendarExceptions === undefined ? [] : project.calendarExceptions,
  };
  // 不正要素は共通バリデーターに渡し、移行処理自体で例外にしない。
  if (Array.isArray(candidate.tasks)) {
    candidate.tasks = candidate.tasks.map(task => task && typeof task === "object" ? migrateSprintIds([task])[0] : task);
  }
  return normalizeImportedProject(candidate, { allowEditingValues: true });
}

/** A download-only copy represents the interrupted edit, not a restored
 * browser session. Migrating a legacy sprintId here would activate its
 * date constraint on JSON import and diverge from the saved rawTasks. */
export function normalizeReloadBackup(project, versions) {
  return normalizeImportedProject({
    ...project, schemaVersion: 1, exportedAt: new Date().toISOString(), versions,
  }, { allowEditingValues: true });
}

/** Recover each complete, valid collection. Never mix the sample with a saved
 * history, infer a current plan from a version, or persist a partial recovery. */
export function restoreStoredProject(projectRead, versionsRead, seed) {
  const issues = [];
  let versions = versionsRead.status === "missing" ? [] : null;
  if (versionsRead.status === "loaded") {
    try { versions = normalizeProjectVersions(versionsRead.value, { allowEditingValues: true }); }
    catch (error) { issues.push(error.issues || []); }
  }

  const fresh = projectRead.status === "missing" && versions?.length === 0;
  let project = null;
  if (projectRead.status === "loaded" || fresh) {
    try { project = normalizeStoredProject(fresh ? seed : projectRead.value, []); }
    catch (error) { issues.push(error.issues || []); }
  }

  const recovery = project ? (versions ? null : "planOnly") : (versions?.length ? "historyOnly" : "noData");
  const data = project || normalizeStoredProject({ tasks: [] }, []);
  return { data: { ...data, versions: versions || [] }, recovery, issues: issues.flat() };
}
