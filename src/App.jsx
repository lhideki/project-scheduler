import React, { useState, useEffect, useLayoutEffect, useMemo, useRef, useReducer, useCallback } from "react";
import {
  Play, X, AlertTriangle, Check, Clock, GitBranch, Users, Table2,
  History, Download, Upload, CalendarRange, CalendarOff, Copy, RefreshCw, Link,
  Share2, Camera, Image as ImageIcon, Languages,
} from "lucide-react";

import { toISO, parseISO, buildHolidayMap, makeCalendar } from "./lib/calendar.js";
import { migrateSprintIds, isGroupId, buildFlatList, ancestorChain } from "./lib/taskTree.js";
import { runCPM, buildDisplaySchedule, deriveProjectStart, computeAutoSchedule } from "./lib/scheduling.js";
import { applyScheduleStartDates } from "./lib/schedulingFeedback.js";
import { SchedulingResult } from "./components/SchedulingResult.jsx";
import { LevelWarningsBanner } from "./components/LevelWarningsBanner.jsx";
import { detectSprintConflicts } from "./lib/sprints.js";
import { detectDependencyIssues, groupDependencyIssuesByTask } from "./lib/dependencyIssues.js";
import {
  LOCALES, formatDependencyIssueMessage, dependencyIssueLabel,
  formatSprintConflictReason, formatSprintConflictSprintNames, formatProjectIssue,
} from "./lib/i18n.js";
import {
  downloadJSON, downloadTextFile, copyTextToClipboard, generateMermaidGantt,
  buildProjectExport, buildCompatibleHistoryCopy, getExportProblem, prepareProjectImport,
} from "./lib/exportUtils.js";
import { buildExportFilename } from "./lib/exportFilename.js";
import { useUtcToday } from "./components/useUtcToday.js";
import { seedData } from "./lib/seedData.js";
import { nextVersionName, versionLabels } from "./lib/versionNames.js";
import { buildVersionSnapshot, hasFullVersionSnapshot, previewVersionImport, restoreVersionSnapshot } from "./lib/versionSnapshot.js";
import { createTaskHistory, taskHistoryReducer, canUndoTasks, canRedoTasks } from "./lib/history.js";
import { createProjectStorage } from "./storage.js";
import { createAutoSaver, getAutoSaveStatus } from "./lib/autoSave.js";
import { normalizeReloadBackup, normalizeStoredProject, restoreStoredProject } from "./lib/storedProject.js";
import { getLinkedProjectKey } from "./lib/linkedProject.js";
import { readEmbeddedProject, buildSharedHtml } from "./dom/embeddedProjectDom.js";
import {
  getLinkedFileHandle, pickLinkedProjectFile, queryLinkedFilePermission,
  readLinkedProjectFile, requestLinkedFilePermission, saveLinkedFileHandle,
  supportsPersistentFileHandle,
} from "./dom/linkedProjectFile.js";
import { DEFAULT_WBS_COLS } from "./constants.js";
import { IconBtn } from "./components/IconBtn.jsx";
import { ModalDialog } from "./components/ModalDialog.jsx";
import { ProjectName } from "./components/ProjectName.jsx";
import { ExportMenu } from "./components/ExportMenu.jsx";
import { Tab } from "./components/Tab.jsx";
import { WBSGanttView } from "./components/WBSGanttView.jsx";
import { NetworkView } from "./components/NetworkView.jsx";
import { ResourceView } from "./components/ResourceView.jsx";
import { SprintsView } from "./components/SprintsView.jsx";
import { CalendarView } from "./components/CalendarView.jsx";
import { VersionsView } from "./components/VersionsView.jsx";
import { useI18n, useLocaleSetting } from "./components/I18nProvider.jsx";

/* =========================================================================================
   13. アプリ本体
   ========================================================================================= */
function ProjectIssueList({ issues }) {
  const { t } = useI18n();
  if (!issues.length) return null;
  return <ul className="mt-1 max-h-36 overflow-auto space-y-1">
    {issues.map((issue, index) => <li key={index}>
      <span className="font-mono wrap-anywhere">{issue.path || "$"}</span>: {formatProjectIssue(t, issue)}
    </li>)}
  </ul>;
}

export default function App() {
  const { t, format, fmtDate, fmtDateTime } = useI18n();
  const { locale, setLocale } = useLocaleSetting();
  // 共有用HTMLの書き出し日時（日本語は「2026/09/26 09:41」）。解釈できない値はそのまま表示する。
  function fmtExportedAt(iso) {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? String(iso || "") : format.dateTime(d, "dateTimeShort");
  }
  const seed = useMemo(() => seedData(), []);
  // 「共有用HTML」に埋め込まれたプロジェクトデータ（embedded 起動）。
  // linked（?schedule=）と同様に「原本と切り離されたデータを表示中」というセマンティクスを持ち、
  // 画面上の変更は localStorage へ自動保存しない（リロードで埋め込み時点の状態に戻る）。
  const embeddedProject = useMemo(() => readEmbeddedProject(), []);
  const linkedProjectKey = useMemo(
    // 共有用HTMLを ?schedule= 付きで開いた場合は embedded を優先し、linked 処理はしない。
    () => (typeof window === "undefined" || embeddedProject ? null : getLinkedProjectKey(window.location.search)),
    [embeddedProject]
  );
  // localStorage への自動保存を止めるべき起動モードか（linked / embedded）。
  const autoSaveDisabled = !!linkedProjectKey || !!embeddedProject;
  // 初期表示に使うデータ。embedded は埋め込みデータをそのまま初期状態にする（フラッシュを避ける）。
  // linked は初回ロード effect でファイルから読み込むため空で開始する。
  const initialProject = useMemo(() => {
    if (embeddedProject && embeddedProject.ok) {
      const d = embeddedProject.data;
      return {
        projectName: d.projectName,
        tasks: migrateSprintIds(d.tasks),
        resources: d.resources,
        sprints: d.sprints,
        versions: d.versions,
        levelingOn: !!d.levelingOn,
        calendarExceptions: Array.isArray(d.calendarExceptions) ? d.calendarExceptions : [],
      };
    }
    // linked、または埋め込みデータの解析に失敗した embedded は空で開始する
    // （後者でサンプルデータを出すと、スナップショットと誤認されるため）。
    if (linkedProjectKey || embeddedProject) {
      return { projectName: "", tasks: [], resources: [], sprints: [], versions: [], levelingOn: false, calendarExceptions: [] };
    }
    return {
      projectName: seed.projectName, tasks: seed.tasks, resources: seed.resources, sprints: seed.sprints,
      versions: [], levelingOn: false, calendarExceptions: seed.calendarExceptions || [],
    };
  }, [embeddedProject, linkedProjectKey, seed]);
  const [taskHistory, dispatchTasks] = useReducer(
    taskHistoryReducer,
    initialProject.tasks,
    createTaskHistory
  );
  const tasks = taskHistory.present;
  // Whole-plan replacement must discard uncommitted dependency drafts, even for identical IDs.
  const [taskContextRevision, setTaskContextRevision] = useState(0);
  // 子コンポーネントには従来のReact setterと同じインターフェースを渡し、すべてのタスク更新を
  // 1つの履歴に集約する。読み込み・バージョン復元はresetで履歴を空にする。
  const setTasks = useCallback(value => dispatchTasks({ type: "set", value }), []);
  const editTasks = useCallback((key, value) => dispatchTasks({ type: "edit", key, value }), []);
  const commitTaskEdit = useCallback(() => dispatchTasks({ type: "commit" }), []);
  const resetTasks = useCallback(value => dispatchTasks({ type: "reset", value }), []);
  const undoTasks = useCallback(() => {
    dispatchTasks({ type: "undo" });
    setTaskContextRevision(revision => revision + 1);
  }, []);
  const redoTasks = useCallback(() => {
    dispatchTasks({ type: "redo" });
    setTaskContextRevision(revision => revision + 1);
  }, []);
  // Undo/RedoのキーボードショートカットはWBS/ガント画面内の要素にフォーカスがある場合しか
  // 効かないとヘッダーの「自動スケジューリング実行」ボタン操作直後などに機能しないため、
  // window全体で受け付ける（IME変換中は無視する）。入力欄ではタスク編集用も含めて
  // ブラウザのネイティブUndoに譲る。アプリ全体のUndoはツールバー、または入力欄の外で使う。
  useEffect(() => {
    function isEditableTarget(el) {
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    }
    function handleUndoRedoKeyDown(e) {
      if (e.isComposing || e.keyCode === 229) return;
      const modifier = e.metaKey || e.ctrlKey;
      if (!modifier || e.altKey) return;
      if (isEditableTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "z" && e.shiftKey) {
        if (!canRedoTasks(taskHistory)) return;
        e.preventDefault();
        redoTasks();
      } else if (key === "z") {
        if (!canUndoTasks(taskHistory)) return;
        e.preventDefault();
        undoTasks();
      } else if (key === "y") {
        if (!canRedoTasks(taskHistory)) return;
        e.preventDefault();
        redoTasks();
      }
    }
    window.addEventListener("keydown", handleUndoRedoKeyDown);
    return () => window.removeEventListener("keydown", handleUndoRedoKeyDown);
  }, [taskHistory, undoTasks, redoTasks]);
  // Display metadata is deliberately independent of schedule Undo and version snapshots.
  const [projectName, setProjectName] = useState(initialProject.projectName);
  const [projectRevision, setProjectRevision] = useState(0);
  const displayedProjectName = projectName || t("projectName.untitled");
  useEffect(() => {
    document.title = `${displayedProjectName} | Project Scheduler`;
  }, [displayedProjectName]);
  const [resources, setResources] = useState(initialProject.resources);
  const [sprints, setSprints] = useState(initialProject.sprints);
  const [calendarExceptions, setCalendarExceptions] = useState(initialProject.calendarExceptions);
  const [versions, setVersions] = useState(initialProject.versions);
  const versionNames = useMemo(() => versionLabels(versions, t), [versions, t]);
  // A file read/confirmation can outlive version edits; merge only against committed history.
  const versionsRef = useRef(versions);
  useLayoutEffect(() => { versionsRef.current = versions; }, [versions]);
  const [tab, setTab] = useState("gantt");
  // 計画内の画面切り替えをまたぐのは、貼り付け時に参照先を照合できるセルと行。
  const [wbsClipboard, setWbsClipboard] = useState(null);
  useEffect(() => {
    if (tab !== "gantt") setWbsClipboard(value => value?.reference ? value : null);
  }, [tab]);
  const [selectedId, setSelectedId] = useState(null);
  const [collapsed, setCollapsed] = useState(new Set());
  const [dayWidth, setDayWidth] = useState(20);
  const [colWidths, setColWidths] = useState(DEFAULT_WBS_COLS);
  // 「自動スケジューリング実行」によって開始日が実際に変化したタスクIDの集合。
  // 該当タスクの開始日欄のみボールド表示し、次に tasks/resources/sprints のいずれかが
  // 変化する操作が行われたら解除する（その変化がこの集合設定自体によるもの＝
  // runScheduling による書き戻しの場合はスキップする）。
  const [autoScheduleHighlightIds, setAutoScheduleHighlightIds] = useState(() => new Set());
  const skipHighlightClearRef = useRef(false);
  const [schedulingResult, setSchedulingResult] = useState(null);
  const [baselineVersionId, setBaselineVersionId] = useState(null);
  const [levelingOn, setLevelingOn] = useState(initialProject.levelingOn);
  const [loaded, setLoaded] = useState(false);
  const [incompleteRead, setIncompleteRead] = useState(false);
  const [missingSavedFile, setMissingSavedFile] = useState(false);
  const [reloadBackup, setReloadBackup] = useState(null);
  const [toast, setToast] = useState(null);
  const toastId = useRef(0);
  const [saveState, setSaveState] = useState(null);
  const [projectStorage] = useState(createProjectStorage);
  const startupSaveRef = useRef();
  const deferSampleRef = useRef(false);
  const [saveConflict, setSaveConflict] = useState(false);
  const [restoreBlocked, setRestoreBlocked] = useState(false);
  const [exportProblem, setExportProblem] = useState(null);
  const exportNotice = useRef(null);
  // Opening a far tab on a narrow screen can scroll the entire document.
  // Reveal the first part of the warning and its choices without stealing focus.
  useLayoutEffect(() => {
    if (exportProblem) exportNotice.current?.scrollIntoView({ block: "nearest", inline: "start" });
  }, [exportProblem]);
  const [importResult, setImportResult] = useState(() => embeddedProject && !embeddedProject.ok
    ? { kind: embeddedProject.syntaxError ? "syntax" : "invalid", issues: embeddedProject.issues || [] }
    : null);
  const autoSaverRef = useRef(null);
  const initialSnapshotRef = useRef();
  const importSequenceRef = useRef(0);
  const pendingLinkRef = useRef(null);
  const fileInputRef = useRef(null);
  const linkedFileInputRef = useRef(null);
  const ganttViewRef = useRef(null);
  const linkedFileRef = useRef(null);
  const linkedSourceRef = useRef(null);
  // The displayed file can be valid even if remembering it for the next visit fails.
  const [linkSave, setLinkSave] = useState(null);
  const [linkedProjectState, setLinkedProjectState] = useState(() => (
    linkedProjectKey
      ? { status: "loading", fileName: null, lastModified: null, persistent: false, message: null }
      : null
  ));
  const [confirmState, setConfirmState] = useState(null); // { message, confirmLabel, danger, onConfirm }
  const [sprintConflictOpen, setSprintConflictOpen] = useState(false);
  const [dependencyIssuesOpen, setDependencyIssuesOpen] = useState(false);
  // 依存関係の矛盾の一覧から選んだタスクを WBS/ガント画面で表示させる要求（seq は同じタスクの再選択用）。
  // WBS/ガント画面がスクロールし終えたら null に戻す（タブを切り替えて戻ったときに再スクロールしないように）。
  const [revealTaskRequest, setRevealTaskRequest] = useState(null);
  const revealTaskSeqRef = useRef(0);
  // window.confirm はアーティファクトのサンドボックス化された iframe 内では許可されず
  // 常に false を返す（＝何も起きない）ことがあるため、自前の確認モーダルを使う。
  function requestConfirm(message, onConfirm, confirmLabel = t("confirm.defaultLabel"), danger = true, { replacesProject = false } = {}) {
    setConfirmState({ message, onConfirm, confirmLabel, danger, replacesProject });
  }

  // 開始日が未入力のタスクしかない場合の起点。通常は「今日」だが、共有用HTML（embedded）では
  // 書き出し時点の日付に固定する（後日開いてもスケジュールが今日基準で再計算されないように）。
  const todayISO = useUtcToday();
  const scheduleAnchorToday = useMemo(() => {
    if (embeddedProject && embeddedProject.ok) {
      const d = new Date(embeddedProject.data.exportedAt);
      if (!Number.isNaN(d.getTime())) return toISO(d);
    }
    return todayISO;
  }, [embeddedProject, todayISO]);
  const projectStart = useMemo(
    () => deriveProjectStart(tasks, scheduleAnchorToday),
    [tasks, scheduleAnchorToday]
  );

  const holidayMap = useMemo(() => {
    const y = parseISO(projectStart).getUTCFullYear();
    return buildHolidayMap(y - 1, y + 6);
  }, [projectStart]);
  const cal = useMemo(() => makeCalendar(holidayMap, calendarExceptions), [holidayMap, calendarExceptions]);

  const cpm = useMemo(() => runCPM(tasks, cal, projectStart, sprints), [tasks, cal, projectStart, sprints]);

  // 表示スケジュール（平準化ONなら担当者の稼働上限に合わせて延長した日程）と日別割当。
  // 組み立ては CLI（computeSchedule）と共通の buildDisplaySchedule に一本化している。
  const { schedule, levelWarnings } = useMemo(
    () => buildDisplaySchedule(tasks, cpm.result, resources, cal, sprints, { leveling: levelingOn }),
    [levelingOn, cpm, tasks, resources, cal, sprints]
  );

  const projectEnd = useMemo(() => {
    let mx = cpm.projectEnd;
    schedule.forEach(v => { if (v.schedFinish && v.schedFinish > mx) mx = v.schedFinish; });
    return mx;
  }, [schedule, cpm]);

  // React batches this synchronous update: validation/merging has finished before any state changes.
  // Reset task-only Undo so it cannot put old tasks into a newly imported resource/calendar context.
  function applyProject(data) {
    setProjectName(data.projectName);
    setProjectRevision(revision => revision + 1); // discard any draft for the previous plan
    setWbsClipboard(null);
    // A delayed read can finish while an action still targets the previous plan.
    setConfirmState(null);
    setSprintConflictOpen(false);
    setDependencyIssuesOpen(false);
    setRevealTaskRequest(null);
    resetTasks(data.tasks);
    setTaskContextRevision(revision => revision + 1);
    setResources(data.resources);
    setSprints(data.sprints);
    setVersions(data.versions);
    setLevelingOn(data.levelingOn);
    setCalendarExceptions(data.calendarExceptions);
    setSelectedId(null);
    setBaselineVersionId(null);
    setCollapsed(new Set());
  }

  function removeResource(id) {
    setResources(prev => prev.filter(r => r.id !== id));
    dispatchTasks({ type: "remove-resource", id });
  }

  function removeSprint(id) {
    setSprints(prev => prev.filter(s => s.id !== id));
    dispatchTasks({ type: "remove-sprint", id });
  }

  function applyLinkedProject(data, fileInfo, persistent) {
    // Retain the immutable inputs already used by the editor, not a second
    // serialized copy or a write to the linked file.
    linkedSourceRef.current = data;
    applyProject(data);
    setLinkSave(null);
    setLinkedProjectState({
      status: "loaded",
      fileName: fileInfo.name,
      lastModified: fileInfo.lastModified,
      persistent,
      message: null,
    });
  }

  // File reads and permission requests cannot be interrupted reliably. Only
  // the current selection may update the screen or replace the stored handle.
  function beginLinkedRead({ selecting = false } = {}) {
    const sequence = ++importSequenceRef.current;
    const request = { selecting, sequence, previous: pendingLinkRef.current?.previous ?? linkedProjectState };
    pendingLinkRef.current = request;
    setLinkedProjectState(prev => ({ ...prev, status: "loading", message: null }));
    return request;
  }
  function finishLinkedRead(request) {
    if (pendingLinkRef.current !== request) return false;
    pendingLinkRef.current = null;
    return true;
  }
  function cancelLinkedRead() {
    const request = pendingLinkRef.current;
    if (!request) return false;
    pendingLinkRef.current = null;
    setLinkedProjectState(request.previous);
    return true;
  }

  async function loadLinkedProjectFile(source, persistent, request, { remember = false } = {}) {
    let fileInfo;
    try {
      fileInfo = await readLinkedProjectFile(source);
    } catch {
      if (!finishLinkedRead(request)) return false;
      setLinkedProjectState(prev => ({
        ...(prev || {}), status: "error", persistent, message: "readFailed",
      }));
      return false;
    }
    if (!finishLinkedRead(request)) return false;
    try {
      const { data, issues } = prepareProjectImport(JSON.parse(fileInfo.text), [], { mergeVersions: false });
      const apply = () => {
        // Another file choice can arrive while the confirmation is open.
        if (request.sequence !== importSequenceRef.current) return false;
        if (!persistent) linkedFileRef.current = null;
        applyLinkedProject(data, fileInfo, persistent);
        setImportResult(issues.length ? { kind: "warnings", issues } : null);
        return persistent ? keepLinkedHandle(source, remember) : true;
      };
      // File selection is not permission to discard edits. Validate first
      // and leave the current association untouched until confirmation.
      if (request.selecting && hasLinkedEdits()) {
        setLinkedProjectState(request.previous);
        requestConfirm(t("linked.confirmReplace", { fileName: fileInfo.name }), apply,
          t("linked.replace"), true, { replacesProject: true });
        return false;
      }
      return apply();
    } catch (err) {
      setImportResult({ kind: err instanceof SyntaxError ? "syntax" : "invalid", issues: err.issues || [] });
      setLinkedProjectState(prev => ({
        ...(prev || {}),
        status: "error",
        persistent,
        // message は linked.errors.* のキー（表示時に翻訳する。言語を切り替えても追従させるため）
        message: err?.message === "invalid_project_json" ? "invalidFormat" : "parseFailed",
      }));
      return false;
    }
  }

  async function loadLinkedProjectHandle(handle, request, { requestPermission = false, remember = false } = {}) {
    let permission = await queryLinkedFilePermission(handle);
    if (pendingLinkRef.current !== request) return false;
    if (permission !== "granted" && requestPermission) {
      permission = await requestLinkedFilePermission(handle);
      if (pendingLinkRef.current !== request) return false;
    }
    if (permission !== "granted") {
      finishLinkedRead(request);
      // Retry this exact selection, even if another file is still associated with the key.
      linkedFileRef.current = { handle, remember };
      setLinkedProjectState(prev => ({
        ...(prev || {}), status: "permission-required", fileName: handle.name, persistent: true, message: null,
      }));
      return false;
    }
    return loadLinkedProjectFile(handle, true, request, { remember });
  }

  async function keepLinkedHandle(handle, remember) {
    const selection = { handle };
    linkedFileRef.current = selection;
    // Validation precedes any write. Only the corresponding save may settle its notice.
    if (remember) {
      const saving = { fileName: handle.name, failed: false };
      setLinkSave(saving);
      try {
        await saveLinkedFileHandle(linkedProjectKey, handle);
        setLinkSave(current => current === saving ? null : current);
      } catch {
        setLinkSave(current => current === saving ? { ...saving, failed: true } : current);
        return false;
      }
    }
    return linkedFileRef.current === selection && !pendingLinkRef.current;
  }

  // 初回ロード。schedule queryがある場合はローカル保存より関連付け済みJSONを優先する。
  useEffect(() => {
    (async () => {
      if (embeddedProject) {
        // 共有用HTML。埋め込みデータは initialProject で初期状態へ反映済みなので、
        // localStorage は一切読み書きしない（リロードで埋め込み時点に戻る）。
        setLoaded(true);
        return;
      }
      if (linkedProjectKey) {
        const handle = await getLinkedFileHandle(linkedProjectKey);
        if (handle) {
          await loadLinkedProjectHandle(handle, beginLinkedRead());
        } else {
          setLinkedProjectState({
            status: "selection-required", fileName: null, lastModified: null,
            persistent: false, message: null,
          });
        }
      } else {
        const hadSavedFile = projectStorage.takeSavedFileHint();
        const [projectRead, versionsRead] = await projectStorage.read();
        if (projectRead.status === "incomplete") {
          setIncompleteRead(true);
          return;
        }
        let interrupted;
        let downloadOnly = false;
        const retry = projectStorage.takeReload({
          onConflict: edit => { interrupted = edit; },
          onDownload: edit => { interrupted = edit; downloadOnly = true; },
        });
        const { data, recovery, issues } = restoreStoredProject(projectRead, versionsRead, seed);
        // Even an exact match cannot authorize overwriting unreadable data.
        // A replacement confirmed before the reload may still be in the queue.
        if (recovery && retry) interrupted = retry;
        let backup;
        if (interrupted) {
          try {
            const copy = normalizeReloadBackup(interrupted.project, interrupted.versions);
            const message = recovery ? "save.reloadUnrestored" : downloadOnly ? "save.reloadUnsaved" : "save.reloadConflict";
            backup = { data: copy, needsRepair: !!getExportProblem(copy), message };
            setReloadBackup(backup);
          } catch { /* A damaged retry must not prevent recovery of the saved data. */ }
        }
        // A file: tab may see empty storage. Another tab can also clear both
        // keys during a pending reload. Do not repopulate them with the sample.
        deferSampleRef.current = (projectStorage.directFile || !!backup) && !retry &&
          projectRead.status === "missing" && versionsRead.status === "missing";
        // A file: reload can temporarily hide BOTH keys. Show a choice
        // before making the sample editable. Never hide a recoverable edit.
        if (hadSavedFile && deferSampleRef.current && !backup) setMissingSavedFile(true);
        let restored = data;
        if (recovery) {
          // Only an explicit, confirmed retry can replace the original pair.
          setRestoreBlocked(true);
          setImportResult({ kind: "restore", recovery, issues });
        } else if (retry) {
          try {
            restored = normalizeStoredProject(retry.project, retry.versions, seed.resources);
            // The retry is an unsaved edit, including for leave warnings and
            // file-tab notifications. The regular queue must still save it.
            startupSaveRef.current = null;
            initialSnapshotRef.current = null;
          } catch { /* Keep the validated plan if the staged edit is invalid. */ }
        }
        applyProject(restored);
      }
      setLoaded(true);
    })();
    // eslint-disable-next-line
  }, [linkedProjectKey, embeddedProject, resetTasks, seed.resources, projectStorage]);

  // 自動スケジューリング実行によるボールド表示は、次に何らかの編集操作が行われたら解除する。
  // runScheduling 自身が行う書き戻し（setTasks）による変化はここでスキップする。
  useEffect(() => {
    if (skipHighlightClearRef.current) {
      skipHighlightClearRef.current = false;
      return;
    }
    setAutoScheduleHighlightIds(prev => (prev.size ? new Set() : prev));
  }, [tasks, resources, sprints]);

  useEffect(() => {
    if (!loaded || autoSaveDisabled || restoreBlocked || saveConflict) return;
    return projectStorage.watch(() => setSaveConflict(true));
  }, [projectStorage, loaded, autoSaveDisabled, restoreBlocked, saveConflict]);

  // One serialized queue owns both keys, including version creation/deletion/renaming.
  // A badge only becomes "saved" after both writes for the latest edit have succeeded.
  useEffect(() => {
    const saver = createAutoSaver({
      persist: async snapshot => {
        const edited = snapshot !== startupSaveRef.current;
        if (edited) startupSaveRef.current = null;
        const result = await projectStorage.write(snapshot, { edited });
        if (result === "conflict") setSaveConflict(true);
        return result === "saved";
      },
      onState: state => setSaveState({ ...state, incomplete: projectStorage.incomplete }),
    });
    autoSaverRef.current = saver;
    return () => { saver.dispose(); autoSaverRef.current = null; };
  }, [projectStorage]);

  const saveSnapshot = useMemo(() => ({
    project: { projectName, tasks, resources, sprints, levelingOn, calendarExceptions }, versions,
  }), [projectName, tasks, resources, sprints, levelingOn, calendarExceptions, versions]);
  // A linked plan has no autosave. An edit committed while a file is being
  // opened must win even if the user has since returned to the original value.
  function keepLinkedEdits() {
    if (cancelLinkedRead()) showToast(t("toast.linkedEditKept"), { error: true });
  }
  useLayoutEffect(keepLinkedEdits, [saveSnapshot]);
  // Drafts (quick add, dependencies, rename, partially typed years) can precede saveSnapshot.
  function onDraftInput({ target }) {
    if (target.type === "text" || target.type === "number" || target.type === "date" || target.tagName === "TEXTAREA") keepLinkedEdits();
  }
  // Render against this exact snapshot, even before the passive autosave effect runs.
  const saveStatus = saveConflict ? "failed" : getAutoSaveStatus(saveState, saveSnapshot, { restoreBlocked });
  // The reported paths and the choice to omit history apply only to this edit.
  useEffect(() => { setExportProblem(null); }, [saveSnapshot]);

  useEffect(() => {
    if (!loaded || autoSaveDisabled || restoreBlocked || saveConflict) return;
    // Only announce user edits to other tabs of the same local HTML.
    if (startupSaveRef.current === undefined) startupSaveRef.current = saveSnapshot;
    if (deferSampleRef.current && startupSaveRef.current === saveSnapshot) {
      setSaveState({ status: "sample", snapshot: saveSnapshot });
      return;
    }
    autoSaverRef.current.update(saveSnapshot);
  }, [saveSnapshot, loaded, autoSaveDisabled, restoreBlocked, saveConflict]);

  // A successful save has no pending retry. Warn only about a previously
  // visible local plan disappearing, including on a second unsuccessful reload.
  useLayoutEffect(() => {
    if (!projectStorage.directFile || !loaded || autoSaveDisabled || saveConflict ||
        (saveStatus !== "saved" && !missingSavedFile)) return;
    window.addEventListener("pageswap", projectStorage.rememberSavedFile);
    return () => window.removeEventListener("pageswap", projectStorage.rememberSavedFile);
  }, [projectStorage, loaded, autoSaveDisabled, saveConflict, saveStatus, missingSavedFile]);

  // Begin a pending write while the page can still run. A host storage API may
  // be asynchronous, so keep the browser's leave warning until both keys succeed.
  useEffect(() => {
    if (!loaded || autoSaveDisabled) return;
    // Startup also schedules a normalized copy of an already stored plan.
    // Opening a different file immediately must not flush that copy or warn.
    if (initialSnapshotRef.current === undefined) initialSnapshotRef.current = saveSnapshot;
    if (initialSnapshotRef.current === saveSnapshot) return;
    initialSnapshotRef.current = null; // Release the original history after the first edit.
    if (saveStatus === "saved") return;
    // After a failed restore, guard new edits on exit but never replace
    // unreadable data without the user's explicit retry confirmation.
    const saver = restoreBlocked ? null : autoSaverRef.current;
    function flush() { saver?.flushPending(); }
    function onPageSwap(event) {
      // Unlike pagehide, pageswap can distinguish a confirmed reload from a
      // departure. Never stage a copy on a plain navigation or tab close.
      if (!event.isTrusted || event.activation?.navigationType !== "reload") return;
      // A conflict can pause a tab whose latest edit had already been saved.
      if (getAutoSaveStatus(saveState, saveSnapshot) === "saved") return;
      const downloadOnly = restoreBlocked || (saveStatus === "failed" && !projectStorage.incomplete);
      projectStorage.stageReload(saveSnapshot, { downloadOnly });
    }
    function onVisibilityChange() {
      if (document.visibilityState === "hidden") flush();
    }
    function onBeforeUnload(event) {
      flush();
      event.preventDefault();
      event.returnValue = true;
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flush);
    window.addEventListener("pageswap", onPageSwap);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("pageswap", onPageSwap);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [loaded, autoSaveDisabled, restoreBlocked, saveStatus, saveState, saveSnapshot, projectStorage]);

  function retrySave() {
    const retry = () => {
      setRestoreBlocked(false);
      setImportResult(prev => prev?.kind === "restore" ? null : prev);
      autoSaverRef.current.update(saveSnapshot, { immediate: true });
    };
    if (restoreBlocked) requestConfirm(t("save.replaceUnreadable"), retry, t("save.retry"));
    else retry();
  }

  function renameVersion(id, newName) {
    setVersions(prev => prev.map(v => (v.id === id ? { ...v, name: newName } : v)));
  }

  function showToast(message, { error = false } = {}) {
    setToast({ message, error, id: ++toastId.current });
  }
  useEffect(() => {
    if (!toast) return;
    // 直前の通知のタイマーで、次の操作の案内がすぐ消えないようにする。
    const timer = setTimeout(() => setToast(current => current === toast ? null : current), toast.error ? 5000 : 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  function triggerLinkedFileInput() {
    if (linkedFileInputRef.current) linkedFileInputRef.current.click();
  }

  async function selectLinkedProjectFile() {
    if (!linkedProjectKey) return;
    if (!supportsPersistentFileHandle()) {
      triggerLinkedFileInput();
      return;
    }
    const request = beginLinkedRead({ selecting: true });
    try {
      const handle = await pickLinkedProjectFile();
      if (pendingLinkRef.current !== request) return;
      if (!handle) { cancelLinkedRead(); return; }
      await loadLinkedProjectHandle(handle, request, { remember: true });
    } catch (e) {
      if (pendingLinkRef.current !== request) return;
      if (e?.name === "AbortError") { cancelLinkedRead(); return; }
      finishLinkedRead(request);
      setLinkedProjectState(prev => ({
        ...(prev || {}), status: "error", message: "pickFailed",
      }));
    }
  }

  function hasLinkedEdits() {
    const source = linkedSourceRef.current || initialProject;
    return source.versions !== saveSnapshot.versions ||
      Object.entries(saveSnapshot.project).some(([key, value]) => value !== source[key]);
  }

  async function reloadLinkedProject() {
    const { handle, remember } = linkedFileRef.current || {};
    if (!handle) {
      await selectLinkedProjectFile();
      return;
    }
    const reload = async () => {
      const loadedFromFile = await loadLinkedProjectHandle(handle, beginLinkedRead(), { requestPermission: true, remember });
      if (loadedFromFile) showToast(t("toast.linkedReloaded"));
    };
    if (hasLinkedEdits()) {
      requestConfirm(t("linked.confirmReload"), reload, t("linked.reload"), true, { replacesProject: true });
    } else {
      await reload();
    }
  }

  async function handleLinkedFileInput(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    await loadLinkedProjectFile(file, false, beginLinkedRead({ selecting: true }));
  }

  // 通常表示時（cpm useMemo）は手入力済みの開始日を固定の起点として扱い、依存関係による
  // 自動的な後ろ倒しをしない。このボタンを押したときだけ、開始日の入力有無に関わらず
  // 純粋な依存関係ベースのCPM結果を計算し、全リーフタスクの開始日にその結果を書き戻す。
  // リソース平準化がONのときは、平準化後の配置日（＝表示スケジュールと一致する日付）を
  // 書き戻す。CPMの日付を書き戻すと、その後に着手済みにしたタスクが levelResources で
  // startDate へピン留めされ、表示が平準化前の位置に戻って見えてしまうため。
  function runScheduling() {
    try {
      const { startDates, converged } = computeAutoSchedule(
        tasks, cal, projectStart, sprints, resources, { leveling: levelingOn }
      );
      const applied = applyScheduleStartDates(tasks, startDates);
      // Compute the diff before dispatching: the history reducer runs during rendering.
      // A no-op must not create history or suppress highlight clearing on the next edit.
      skipHighlightClearRef.current = applied.changedIds.size > 0;
      setTasks(applied.tasks);
      setAutoScheduleHighlightIds(applied.changedIds);
      setSchedulingResult({
        tasks: applied.tasks, resources, sprints, calendarExceptions, levelingOn,
        changedCount: applied.changedIds.size, converged,
      });
    } catch (error) {
      setSchedulingResult({ tasks, resources, sprints, calendarExceptions, levelingOn, error: true });
    }
  }

  // Results describe exactly one plan/settings snapshot. Editing or undoing invalidates them.
  useEffect(() => {
    setSchedulingResult(previous => previous && (
      previous.tasks !== tasks || previous.resources !== resources || previous.sprints !== sprints ||
      previous.calendarExceptions !== calendarExceptions || previous.levelingOn !== levelingOn
    ) ? null : previous);
  }, [tasks, resources, sprints, calendarExceptions, levelingOn]);

  async function saveVersion(name = nextVersionName(versions, t)) {
    const v = buildVersionSnapshot({ tasks, resources, sprints, calendarExceptions, levelingOn }, schedule, name);
    const next = [v, ...versions];
    setVersions(next);
    showToast(t(autoSaveDisabled || restoreBlocked || saveConflict ? "toast.versionSessionOnly" : "toast.versionPending", { name }));
  }
  function deleteVersion(id) {
    const version = versions.find(v => v.id === id);
    if (!version) return;
    requestConfirm(
      t("versions.confirmDelete", { name: versionNames.get(id), createdAt: fmtDateTime(version.createdAt) }),
      () => {
        // A delayed linked read can load a different snapshot with the same ID.
        if (!versionsRef.current.includes(version)) return;
        setVersions(prev => prev.filter(v => v !== version));
        setBaselineVersionId(prev => (prev === id ? null : prev));
      },
      t("common.deleteConfirm")
    );
  }
  function restoreVersion(id) {
    const v = versions.find(x => x.id === id);
    if (!v) return;
    if (!hasFullVersionSnapshot(v)) {
      showToast(t("toast.versionRestoreUnsupported"));
      return;
    }
    const clearsCalendar = !Array.isArray(v.rawCalendarExceptions) && calendarExceptions.length > 0;
    const message = [t("confirm.restoreVersion", { name: versionNames.get(id), createdAt: fmtDateTime(v.createdAt) })];
    if (clearsCalendar) message.push(t("confirm.restoreVersionLegacyCalendar", { count: calendarExceptions.length }));
    if (typeof v.rawLevelingOn !== "boolean") message.push(t("confirm.restoreVersionLegacyLeveling"));
    requestConfirm(
      message.join("\n\n"),
      () => {
        const restored = restoreVersionSnapshot(v, levelingOn);
        setWbsClipboard(null);
        resetTasks(restored.tasks);
        setTaskContextRevision(revision => revision + 1);
        setResources(restored.resources);
        setSprints(restored.sprints);
        setCalendarExceptions(restored.calendarExceptions);
        setLevelingOn(restored.levelingOn);
        setSelectedId(null);
        showToast(t("toast.versionRestored", { name: versionNames.get(id) }));
      },
      t("confirm.restoreLabel"),
      clearsCalendar,
      { replacesProject: true }
    );
  }

  function exportReloadBackup() {
    const { data } = reloadBackup;
    downloadJSON(buildExportFilename(data.projectName, "reload", data.exportedAt.slice(0, 10)), data);
  }

  function exportProject(kind, { currentOnly = false } = {}) {
    const data = buildProjectExport(tasks, resources, sprints, currentOnly ? [] : versions, levelingOn, calendarExceptions, projectName);
    const problem = getExportProblem(data);
    const filename = buildExportFilename(projectName, kind, toISO(new Date()), { currentOnly });
    const compatible = kind === "json" && problem?.canExportCurrent ? buildCompatibleHistoryCopy(data) : null;
    setExportProblem(problem && { ...problem, kind, compatible, source: saveSnapshot });
    if (problem) setToast(null);
    if (kind === "json") {
      // Keep every edit in the emergency backup, including fields that need repair.
      downloadJSON(filename, data);
      if (!problem) showToast(t("toast.exportedJson"));
      return;
    }
    if (problem) return;
    try {
      const html = buildSharedHtml(data);
      downloadTextFile(filename, html, "text/html");
      showToast(t("toast.exportedSharedHtml"));
    } catch (e) {
      showToast(t("toast.exportSharedHtmlFailed"));
    }
  }
  function exportCompatibleHistory() {
    // This is a second download of the exact plan and versions shown in the notice.
    if (exportProblem?.source !== saveSnapshot || !exportProblem.compatible) return;
    const { data } = exportProblem.compatible;
    downloadJSON(buildExportFilename(data.projectName, "compatible", data.exportedAt.slice(0, 10)), data);
    showToast(t("toast.exportedCompatibleJson", { kept: data.versions.length, total: versions.length }));
  }
  async function copyMermaidGantt() {
    const text = generateMermaidGantt(tasks, schedule, {
      skippedLabel: t("mermaid.skippedLabel"),
      title: t("mermaid.title"), untitled: t("mermaid.untitled"),
    });
    try {
      await copyTextToClipboard(text);
      showToast(t("toast.mermaidCopied"));
    } catch (e) {
      showToast(t("toast.copyFailed"));
    }
  }
  async function copyGanttPng() {
    if (!ganttViewRef.current) {
      showToast(t("toast.pngNeedsGantt"), { error: true });
      return;
    }
    try {
      const filename = buildExportFilename(projectName, "png", new Date().toISOString().slice(0, 10));
      const result = await ganttViewRef.current.copyVisiblePng(filename);
      showToast(result === "copied" ? t("toast.pngCopied") : t("toast.pngDownloaded"));
    } catch (e) {
      // src/dom/ganttPngExport.js のエラーは code を持つので表示中の言語で出す（それ以外はブラウザのメッセージ）
      const detail = e?.code && t.has(`pngErrors.${e.code}`) ? t(`pngErrors.${e.code}`) : String(e?.message || e);
      showToast(t("toast.pngFailed", { message: detail }), { error: true });
    }
  }
  function triggerImport() { fileInputRef.current && fileInputRef.current.click(); }
  async function handleImportFile(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    cancelLinkedRead();
    const sequence = ++importSequenceRef.current;
    let prepared;
    try {
      const text = await file.text();
      if (sequence !== importSequenceRef.current) return;
      prepared = prepareProjectImport(JSON.parse(text), [], { mergeVersions: false });
    } catch (err) {
      if (sequence !== importSequenceRef.current) return;
      setImportResult({ kind: err instanceof SyntaxError ? "syntax" : "invalid", issues: err.issues || [] });
      return;
    }
    confirmProjectImport(prepared, sequence);
  }

  function confirmProjectImport(prepared, sequence) {
    // File reads can finish after versions have been added, renamed or deleted.
    const current = versionsRef.current;
    const { kept, replaced, losingRestore } = previewVersionImport(current, prepared.data.versions);
    const message = [t("confirm.import")];
    if (replaced) message.push(t("confirm.importReplaced", { count: replaced }));
    if (losingRestore) message.push(t("confirm.importLosingRestore", { count: losingRestore }));
    if (kept) message.push(t("confirm.importKept", { count: kept }));
    requestConfirm(message.join("\n\n"), () => {
      if (sequence !== importSequenceRef.current) return;
      if (current !== versionsRef.current) return confirmProjectImport(prepared, sequence);
      try {
        // Validate the merged history again before touching any part of the current plan.
        const merged = prepareProjectImport(prepared.data, current);
        applyProject(merged.data);
        setImportResult(merged.issues.length ? { kind: "warnings", issues: merged.issues } : null);
        showToast(t("toast.imported"));
      } catch (err) {
        setImportResult({ kind: "invalid", issues: err.issues || [] });
      }
    }, t("confirm.importLabel"), losingRestore > 0, { replacesProject: true });
  }

  const criticalCount = useMemo(() => { let c = 0; schedule.forEach(v => { if (v.critical && !v.isSummary) c++; }); return c; }, [schedule]);

  // タスクに設定されたスプリントの期間と、実際に計算されたスケジュールとの矛盾を検出する。
  // 依存関係・固定マイルストーンの日程は常に優先されるため（スプリントは開始日側の下限としてのみ
  // 考慮される）、ここで見つかる矛盾は「スプリント期間に収めようとしたが、依存関係や固定マイルストーンの
  // 都合でそれが叶わなかったタスク」を意味する＝ユーザーに通知すべき内容。
  const sprintConflicts = useMemo(
    () => detectSprintConflicts(tasks, sprints, schedule),
    [tasks, sprints, schedule]
  );

  // 依存関係の矛盾（循環参照・存在しない先行タスク・開始日との矛盾・固定マイルストーンの期日超過）。
  // 表示スケジュール（平準化ON時は平準化後）の上で判定するため、画面に見えている日程と一致する。
  // 日程の自動修正はしない（開始日の矛盾は「自動スケジューリング実行」で解消する）。CLI の validate と同じ判定。
  const dependencyIssues = useMemo(
    () => detectDependencyIssues(tasks, schedule, cal),
    [tasks, schedule, cal]
  );
  const dependencyIssuesByTask = useMemo(() => groupDependencyIssuesByTask(dependencyIssues), [dependencyIssues]);
  const dependencyIssueErrorCount = dependencyIssues.filter(i => i.severity === "error").length;
  const wbsNoById = useMemo(() => new Map(buildFlatList(tasks, new Set()).map(t => [t.id, t.wbsNo])), [tasks]);

  // 一覧から選んだタスクを WBS/ガント画面で選択し、折りたたまれた祖先グループを展開して行を表示する。
  function revealTask(taskId) {
    const byId = {}; tasks.forEach(t => (byId[t.id] = t));
    const ancestorIds = ancestorChain(byId, taskId).map(t => t.id);
    if (ancestorIds.some(id => collapsed.has(id))) {
      setCollapsed(prev => { const n = new Set(prev); ancestorIds.forEach(id => n.delete(id)); return n; });
    }
    setTab("gantt");
    setSelectedId(taskId);
    revealTaskSeqRef.current += 1;
    setRevealTaskRequest({ taskId, seq: revealTaskSeqRef.current });
    setDependencyIssuesOpen(false);
  }

  // Do not expose editable seed data while an asynchronous host is still restoring
  // the stored project: a late read must never overwrite edits or an import.
  if (incompleteRead || missingSavedFile) return (
    <main className="min-h-screen flex items-center justify-center bg-slate-50 p-4 text-slate-800">
      <div className="max-w-md rounded-xl border border-amber-200 bg-white p-5 shadow-xs">
        <div role="alert">
          <h1 className="flex items-center gap-2 text-base font-semibold">
            <AlertTriangle size={18} className="shrink-0 text-amber-600" />{t(missingSavedFile ? "save.fileMissingTitle" : "save.incompleteTitle")}
          </h1>
          <p className="mt-3 text-sm leading-relaxed">{t(missingSavedFile ? "save.fileMissingHelp" : "save.incompleteRead")}</p>
        </div>
        <button type="button" onClick={() => window.location.reload()}
          className="mt-4 flex items-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-sm text-white">
          <RefreshCw size={14} />{t("save.reload")}
        </button>
        {missingSavedFile && (
          <button type="button" onClick={() => setMissingSavedFile(false)}
            className="mt-3 rounded-md border border-slate-300 px-3 py-2 text-sm">
            {t("save.viewSample")}
          </button>
        )}
      </div>
    </main>
  );
  if (!loaded) return <div className="h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500" role="status">{t("save.loading")}</div>;
  const saveHelp = saveConflict ? "save.conflictHelp"
    : saveState?.incomplete ? "save.incompleteHelp"
    : reloadBackup ? "save.currentBackupHelp" : "save.failureHelp";
  const historyDescription = versions.length ? t("header.includedVersions", { count: versions.length }) : undefined;

  // 計画を置き換える確認中は、背面のWBSやタブ列の幅でモバイルの
  // レイアウト領域が広がり、確定・キャンセルが画面外に出るのを防ぐ。
  const planDialogClass = confirmState?.replacesProject ? " max-lg:overflow-hidden" : "";
  return (
    <div className={"flex flex-col bg-slate-50 text-slate-800 ps-app-root" + planDialogClass} onChange={onDraftInput} style={{ fontFamily: "ui-sans-serif, system-ui, sans-serif" }}>
      <style>{`.ps-app-root { height: 100vh; height: 100dvh; width: 100%; }`}</style>
      <div className="flex items-center gap-3 px-4 py-2.5 bg-white border-b border-slate-200 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 max-w-full">
          <div className="w-7 h-7 shrink-0 rounded-md bg-indigo-600 flex items-center justify-center text-white"><GitBranch size={15} /></div>
          <div className="min-w-0">
            <span className="block text-[10px] font-medium tracking-wide text-slate-500">Project Scheduler</span>
            <ProjectName key={projectRevision} value={projectName} displayName={displayedProjectName} onChange={setProjectName} />
          </div>
        </div>
        <div className="flex-1" />
        <input ref={fileInputRef} aria-label={t("header.import")} type="file" accept="application/json,.json" onChange={handleImportFile} style={{ display: "none" }} />
        {linkedProjectKey && (
          <input
            ref={linkedFileInputRef}
            type="file"
            accept="application/json,.json"
            aria-label={t("linked.fileInputLabel")}
            onChange={handleLinkedFileInput}
            className="sr-only"
          />
        )}
        <IconBtn icon={Upload} label={t("header.import")} onClick={triggerImport} small />
        <ExportMenu
          items={[
            { icon: Download, label: t("header.exportJson"), description: historyDescription, onClick: () => exportProject("json") },
            { icon: Share2, label: t("header.exportSharedHtml"), description: historyDescription, onClick: () => exportProject("html") },
            ...(versions.length ? [
              { icon: Download, label: t("header.jsonWithoutHistory"), onClick: () => exportProject("json", { currentOnly: true }) },
              { icon: Share2, label: t("header.htmlWithoutHistory"), onClick: () => exportProject("html", { currentOnly: true }) },
            ] : []),
            { icon: Copy, label: t("header.copyMermaid"), onClick: copyMermaidGantt },
            ...(tab === "gantt"
              ? [{ icon: ImageIcon, label: t("header.copyPng"), onClick: copyGanttPng }]
              : []),
          ]}
        />
        <div className="w-px h-5 bg-slate-200 mx-1" />
        <label className="flex items-center gap-1.5 text-xs text-slate-500 mr-1">
          <input type="checkbox" checked={levelingOn} onChange={e => setLevelingOn(e.target.checked)} />
          {t("header.leveling")}
        </label>
        <IconBtn icon={Play} label={t("header.runScheduling")} onClick={runScheduling} />
        {sprintConflicts.length > 0 && (
          <button
            onClick={() => setSprintConflictOpen(true)}
            title={t("header.sprintConflictsTitle", { count: sprintConflicts.length })}
            aria-label={t("header.sprintConflictsTitle", { count: sprintConflicts.length })}
            className="w-6 h-6 -ml-1.5 flex items-center justify-center rounded-md text-amber-600 hover:bg-amber-50"
          >
            <AlertTriangle size={15} />
          </button>
        )}
        {dependencyIssues.length > 0 && (
          <button
            onClick={() => setDependencyIssuesOpen(true)}
            title={t("header.dependencyIssuesTitle", { count: dependencyIssues.length })}
            className={
              "h-6 px-1.5 flex items-center gap-1 rounded-md text-[11px] font-medium border " +
              (dependencyIssueErrorCount > 0
                ? "text-red-700 bg-red-50 border-red-200 hover:bg-red-100"
                : "text-amber-700 bg-amber-50 border-amber-200 hover:bg-amber-100")
            }
          >
            <AlertTriangle size={13} />
            {t("header.dependencyIssuesButton", { count: dependencyIssues.length })}
          </button>
        )}
        <div className="text-xs font-mono text-slate-500 flex items-center gap-1 border-l border-slate-200 pl-3 ml-1">
          <Clock size={13} /> {t("header.projectEnd", { date: fmtDate(projectEnd) })}
        </div>
        <div className={"text-xs font-mono flex items-center gap-1 " + (criticalCount ? "text-red-600" : "text-slate-400")}>
          <AlertTriangle size={13} /> {t("header.critical", { count: criticalCount })}
        </div>
        <label className="flex items-center gap-1 text-xs text-slate-500 border-l border-slate-200 pl-3" title={t("header.language")}>
          <Languages size={13} aria-hidden="true" />
          <select
            value={locale}
            onChange={e => setLocale(e.target.value)}
            aria-label={t("header.language")}
            className="text-xs border border-slate-200 rounded-sm px-1 py-0.5 bg-white"
          >
            {LOCALES.map(l => <option key={l} value={l}>{t(`header.languageName.${l}`)}</option>)}
          </select>
        </label>
      </div>

      <div className={"px-4 py-1.5 border-b text-xs flex items-center gap-2 flex-wrap " +
        (!autoSaveDisabled && saveStatus === "failed" ? "bg-red-50 border-red-200 text-red-800" : "bg-white border-slate-200 text-slate-500")}>
        <span role="status" aria-live="polite" data-testid="save-status" className="flex items-center gap-1.5">
          {autoSaveDisabled ? <Download size={13} /> : saveStatus === "saved" ? <Check size={13} className="text-emerald-600" /> : saveStatus === "failed" ? <AlertTriangle size={13} /> : <Clock size={13} />}
          {t(autoSaveDisabled ? "save.disabled" : saveConflict ? "save.conflict" : restoreBlocked ? "save.restoreBlocked" : `save.${saveStatus}`)}
        </span>
        {!autoSaveDisabled && saveStatus === "failed" && <>
          <span className="flex-1 min-w-48" role={saveState?.incomplete && !saveConflict ? "alert" : undefined}>
            {t(saveHelp)}
          </span>
          <button type="button" onClick={() => exportProject("json")} className="px-2 py-1 rounded-sm border border-red-200 bg-white flex items-center gap-1"><Download size={12} />{t("save.export")}</button>
          {!saveConflict && <button type="button" onClick={retrySave} className="px-2 py-1 rounded-sm bg-red-700 text-white flex items-center gap-1"><RefreshCw size={12} />{t("save.retry")}</button>}
        </>}
      </div>

      {reloadBackup && (
        <section role="alert" data-testid="reload-backup"
          className="flex flex-wrap items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          <p className="flex-1 min-w-48">
            {t(reloadBackup.message)}
            {reloadBackup.needsRepair && <strong className="block">{t("exportProblem.json")}</strong>}
          </p>
          <button type="button" onClick={exportReloadBackup}
            className="flex items-center gap-1 rounded-sm border border-amber-300 bg-white px-2 py-1">
            <Download size={13} className="shrink-0" />{t("save.backupPrevious")}
          </button>
          <button type="button" aria-label={t("common.close")} className="p-1"
            onClick={() => requestConfirm(t("save.discardPrevious"), () => setReloadBackup(null), t("common.close"))}>
            <X size={15} />
          </button>
        </section>
      )}

      {exportProblem?.source === saveSnapshot && (
        <section ref={exportNotice} role="alert" aria-label={t(`exportProblem.${exportProblem.kind}`)}
          className="shrink-0 max-h-[50dvh] overflow-auto px-4 py-2 border-b text-xs bg-amber-50 border-amber-200 text-amber-900">
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} />
            <strong className="flex-1">{t(`exportProblem.${exportProblem.kind}`)}</strong>
            <button type="button" onClick={() => setExportProblem(null)} aria-label={t("common.close")}><X size={14} /></button>
          </div>
          <p className="mt-1">{t(exportProblem.canExportCurrent ? "exportProblem.history" : "exportProblem.repair")}</p>
          <ProjectIssueList issues={exportProblem.issues} />
          {exportProblem.compatible && (
            <div className="mt-2">
              <p>{t("exportProblem.compatibleSummary", {
                kept: exportProblem.compatible.data.versions.length, skipped: exportProblem.compatible.excluded.length,
              })}</p>
              <ul className="my-1 max-h-20 overflow-auto wrap-anywhere">
                {exportProblem.compatible.excluded.map(({ index, name }) => (
                  <li key={index}><span className="font-mono">versions[{index}]</span> {name}</li>
                ))}
              </ul>
              <button type="button" className="px-2 py-1 rounded-sm border border-amber-500 bg-white hover:bg-amber-100"
                onClick={exportCompatibleHistory}>{t("exportProblem.jsonCompatible")}</button>
            </div>
          )}
          {exportProblem.canExportCurrent && (
            <button type="button" className="mt-2 px-2 py-1 rounded-sm border border-amber-500 bg-white hover:bg-amber-100"
              onClick={() => exportProject(exportProblem.kind, { currentOnly: true })}>
              {t(exportProblem.kind === "json" ? "exportProblem.jsonCurrent" : "exportProblem.htmlCurrent")}
            </button>
          )}
        </section>
      )}

      {importResult && (
        <section role={importResult.kind === "warnings" ? "status" : "alert"} aria-label={t(`importResult.${importResult.kind}`)}
          className={"px-4 py-2 border-b text-xs " + (importResult.kind === "warnings" ? "bg-amber-50 border-amber-200 text-amber-900" : "bg-red-50 border-red-200 text-red-900")}>
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} />
            <strong className="flex-1">{t(`importResult.${importResult.kind}`)}</strong>
            <button type="button" onClick={() => setImportResult(null)} aria-label={t("common.close")}><X size={14} /></button>
          </div>
          {importResult.recovery && <p className="mt-1">{t(`importResult.${importResult.recovery}`)}</p>}
          {importResult.kind !== "warnings" && <p className="mt-1">{t(importResult.kind === "restore" ? "importResult.restoreHelp" : "importResult.unchanged")}</p>}
          <ProjectIssueList issues={importResult.issues} />
        </section>
      )}

      {linkedProjectKey && linkedProjectState && (
        <div className="bg-indigo-50 border-b border-indigo-200 text-xs px-4 py-2 flex items-center gap-3">
          <Link size={14} className="text-indigo-600 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="text-indigo-900 flex items-center gap-2 flex-wrap">
              {linkedProjectState.status === "loading" && (
                <><RefreshCw size={12} className="animate-spin" /> {t("linked.loading")}</>
              )}
              {linkedProjectState.status === "selection-required" && (
                <span>{t("linked.selectionRequired")}</span>
              )}
              {linkedProjectState.status === "permission-required" && (
                <span className="wrap-anywhere">{t("linked.permissionRequired", { fileName: linkedProjectState.fileName })}</span>
              )}
              {linkedProjectState.status === "error" && (
                <span className="text-red-700">
                  {t("linked.error", {
                    message: linkedProjectState.message && t.has(`linked.errors.${linkedProjectState.message}`)
                      ? t(`linked.errors.${linkedProjectState.message}`)
                      : String(linkedProjectState.message || ""),
                  })}
                </span>
              )}
              {linkedProjectState.status === "loaded" && (
                <span>
                  {t.rich(linkedProjectState.lastModified ? "linked.loadedWithDate" : "linked.loaded", {
                    file: chunks => <span className="font-medium">{chunks}</span>,
                    fileName: linkedProjectState.fileName || "",
                    lastModified: linkedProjectState.lastModified ? fmtDateTime(linkedProjectState.lastModified) : "",
                  })}
                </span>
              )}
            </div>
            <div className="text-[11px] text-indigo-600 truncate mt-0.5" title={linkedProjectKey}>
              {t("linked.key")} <code>{linkedProjectKey}</code>
              {linkedProjectState.status === "loaded" && !linkedProjectState.persistent
                ? t("linked.notPersistent")
                : ""}
            </div>
            {linkSave && (
              <div role={linkSave.failed ? "alert" : "status"}
                className={"mt-1 wrap-anywhere " + (linkSave.failed ? "text-red-700" : "text-indigo-700")}>
                {t(linkSave.failed ? "linked.saveFailed" : "linked.saving", { fileName: linkSave.fileName })}
              </div>
            )}
          </div>
          <div className="flex flex-col sm:flex-row items-center gap-2 shrink-0">
            {linkedProjectState.status === "permission-required" && (
              <button
                type="button"
                onClick={selectLinkedProjectFile}
                className="px-2.5 py-1 rounded-md border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-100"
              >
                {t("linked.selectOther")}
              </button>
            )}
            {linkedProjectState.status === "loaded" && linkedProjectState.persistent && !linkSave && (
              <button
                type="button"
                onClick={reloadLinkedProject}
                className="px-2.5 py-1 rounded-md border border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-100 flex items-center gap-1"
              >
                <RefreshCw size={12} /> {t("linked.reload")}
              </button>
            )}
            {linkedProjectState.status !== "loading" && (
              <button
                type="button"
                onClick={linkedProjectState.status === "permission-required" ? reloadLinkedProject : selectLinkedProjectFile}
                className="px-2.5 py-1 rounded-md bg-indigo-600 text-white hover:bg-indigo-700"
              >
                {linkedProjectState.status === "loaded"
                  ? t("linked.selectOther")
                  : linkedProjectState.status === "permission-required"
                    ? t("linked.allowAccess")
                    : linkedProjectState.status === "error"
                      ? t("linked.reselect")
                      : t("linked.select")}
              </button>
            )}
          </div>
        </div>
      )}

      {embeddedProject && (
        <div className="bg-amber-50 border-b border-amber-200 text-xs px-4 py-2 flex items-center gap-3">
          <Camera size={14} className="text-amber-600 shrink-0" />
          <div className="min-w-0 flex-1 text-amber-900">
            {embeddedProject.ok ? (
              t.rich("embedded.banner", {
                b: chunks => <span className="font-medium">{chunks}</span>,
                exportedAt: fmtExportedAt(embeddedProject.data.exportedAt),
              })
            ) : (
              <span className="text-red-700">{t("embedded.loadFailed")}</span>
            )}
          </div>
        </div>
      )}

      {schedulingResult && (
        <SchedulingResult result={schedulingResult} dependencyIssues={dependencyIssues}
          sprintConflicts={sprintConflicts} levelWarnings={levelWarnings} tasks={tasks} wbsNoById={wbsNoById}
          onRevealTask={revealTask} onDismiss={() => setSchedulingResult(null)} />
      )}

      <LevelWarningsBanner warnings={levelWarnings} />

      {/* Keep all six destinations on screen. Only the active table should scroll horizontally. */}
      <div className="flex bg-white border-b border-slate-200 px-3 max-md:grid max-md:grid-cols-3 max-md:shrink-0 max-md:px-2">
        <Tab icon={Table2} label={t("tabs.gantt")} active={tab === "gantt"} onClick={() => setTab("gantt")} />
        <Tab icon={GitBranch} label={t("tabs.network")} active={tab === "network"} onClick={() => setTab("network")} />
        <Tab icon={Users} label={t("tabs.resource")} active={tab === "resource"} onClick={() => setTab("resource")} />
        <Tab icon={CalendarRange} label={t("tabs.sprints")} active={tab === "sprints"} onClick={() => setTab("sprints")} count={sprints.length || null} />
        <Tab icon={CalendarOff} label={t("tabs.calendar")} active={tab === "calendar"} onClick={() => setTab("calendar")} count={calendarExceptions.length || null} />
        <Tab icon={History} label={t("tabs.versions")} active={tab === "versions"} onClick={() => setTab("versions")} count={versions.length || null} />
      </div>

      {/* On narrow screens wrapped controls can otherwise collapse the active view. */}
      <div className="flex-1 min-h-0 max-lg:min-h-48">
        {tab === "gantt" && (
          <WBSGanttView
            ref={ganttViewRef}
            todayISO={todayISO}
            tasks={tasks} setTasks={setTasks} editTasks={editTasks} onCommitTaskEdit={commitTaskEdit} resources={resources} sprints={sprints} cal={cal}
            schedule={schedule} projectEnd={projectEnd}
            selectedId={selectedId} setSelectedId={setSelectedId}
            collapsed={collapsed} setCollapsed={setCollapsed}
            dayWidth={dayWidth} setDayWidth={setDayWidth}
            colWidths={colWidths} setColWidths={setColWidths}
            versions={versions} versionNames={versionNames} baselineVersionId={baselineVersionId} setBaselineVersionId={setBaselineVersionId}
            requestConfirm={requestConfirm}
            autoScheduleHighlightIds={autoScheduleHighlightIds}
            taskContextRevision={taskContextRevision}
            projectRevision={projectRevision}
            clipboard={wbsClipboard} setClipboard={setWbsClipboard}
            dependencyIssuesByTask={dependencyIssuesByTask}
            revealTaskRequest={revealTaskRequest}
            onRevealTaskHandled={() => setRevealTaskRequest(null)}
            onSaveVersion={saveVersion}
            canUndo={canUndoTasks(taskHistory)}
            canRedo={canRedoTasks(taskHistory)}
            onUndo={undoTasks}
            onRedo={redoTasks}
            onNotify={showToast}
          />
        )}
        {tab === "network" && (
          <NetworkView key={projectRevision} tasks={tasks} setTasks={setTasks} schedule={schedule} selectedId={selectedId} setSelectedId={setSelectedId} />
        )}
        {tab === "resource" && (
          <ResourceView key={projectRevision} resources={resources} setResources={setResources} removeResource={removeResource} tasks={tasks} schedule={schedule} requestConfirm={requestConfirm} />
        )}
        {tab === "sprints" && (
          <SprintsView key={projectRevision} sprints={sprints} setSprints={setSprints} removeSprint={removeSprint} tasks={tasks} requestConfirm={requestConfirm} />
        )}
        {tab === "calendar" && (
          <CalendarView key={projectRevision}
            calendarExceptions={calendarExceptions} setCalendarExceptions={setCalendarExceptions}
            cal={cal} requestConfirm={requestConfirm}
          />
        )}
        {tab === "versions" && (
          <VersionsView key={projectRevision} versions={versions} versionNames={versionNames} onSave={saveVersion} onDelete={deleteVersion} onRename={renameVersion} onRestore={restoreVersion} resources={resources} />
        )}
      </div>

      {toast && (
        <div key={toast.id} role={toast.error ? "alert" : undefined}
          className="fixed bottom-4 right-4 bg-slate-900 text-white text-xs px-3.5 py-2 rounded-lg shadow-lg flex items-center gap-2 z-50">
          {toast.error ? <AlertTriangle size={13} className="shrink-0 text-amber-300" /> : <Check size={13} className="text-emerald-400" />}
          {toast.message}
        </div>
      )}
      {confirmState && (
        <ModalDialog labelledBy="confirmation-message" focusKey={confirmState} onClose={() => setConfirmState(null)}
          className="bg-white rounded-xl shadow-2xl w-full max-w-sm p-5">
          <p id="confirmation-message" className="text-sm text-slate-700 mb-5 whitespace-pre-wrap wrap-anywhere max-h-[calc(100dvh-8rem)] overflow-y-auto">{confirmState.message}</p>
          <div className="flex justify-end gap-2">
            <IconBtn label={t("common.cancel")} onClick={() => setConfirmState(null)} small />
            <IconBtn
              label={confirmState.confirmLabel}
              danger={confirmState.danger}
              active={!confirmState.danger}
              small
              onClick={() => { const fn = confirmState.onConfirm; setConfirmState(null); fn && fn(); }}
            />
          </div>
        </ModalDialog>
      )}
      {!confirmState && sprintConflictOpen && (
        <ModalDialog labelledBy="sprint-conflict-title" onClose={() => setSprintConflictOpen(false)}
          className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 shrink-0">
            <div id="sprint-conflict-title" className="flex items-center gap-2 text-sm font-semibold text-amber-700">
              <AlertTriangle size={15} />
              {t("sprintConflicts.title", { count: sprintConflicts.length })}
            </div>
            <button onClick={() => setSprintConflictOpen(false)} aria-label={t("common.close")} className="text-slate-400 hover:text-slate-700">
              <X size={16} />
            </button>
          </div>
          <div className="p-4 space-y-3 overflow-y-auto">
            <p className="text-xs text-slate-500">
              {t("sprintConflicts.description")}
            </p>
            {sprintConflicts.map(c => (
              <div key={c.taskId} className="border border-amber-200 bg-amber-50 rounded-lg px-3 py-2">
                <div className="text-xs font-medium text-slate-700">
                  {c.wbsNo && <span className="font-mono text-slate-400 mr-1">{c.wbsNo}</span>}
                  {c.name}
                  <span className="ml-1 text-slate-400 font-normal">{t("sprintConflicts.sprintNames", { names: formatSprintConflictSprintNames(t, c) })}</span>
                </div>
                <ul className="mt-1 space-y-0.5">
                  {c.reasons.map((r, i) => (
                    <li key={i} className="text-[11px] text-amber-700">{t("common.bullet")}{formatSprintConflictReason(t, r)}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-100 shrink-0">
            <IconBtn label={t("common.close")} onClick={() => setSprintConflictOpen(false)} small />
          </div>
        </ModalDialog>
      )}
      {!confirmState && !sprintConflictOpen && dependencyIssuesOpen && (
        <ModalDialog labelledBy="dependency-issues-dialog-title" onClose={() => setDependencyIssuesOpen(false)}
          className="bg-white rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 shrink-0">
            <div id="dependency-issues-dialog-title" className={"flex items-center gap-2 text-sm font-semibold " + (dependencyIssueErrorCount > 0 ? "text-red-700" : "text-amber-700")}>
              <AlertTriangle size={15} />
              {t("dependencyIssues.dialogTitle", { count: dependencyIssues.length })}
            </div>
            <button onClick={() => setDependencyIssuesOpen(false)} aria-label={t("common.close")} className="text-slate-400 hover:text-slate-700">
              <X size={16} />
            </button>
          </div>
          <div className="p-4 space-y-3 overflow-y-auto">
            <p className="text-xs text-slate-500">
              {t("dependencyIssues.dialogDescription")}
            </p>
            {dependencyIssues.map((issue, idx) => {
              const isError = issue.severity === "error";
              const kind = dependencyIssueLabel(t, issue.code);
              const target = issue.ids.map(id => tasks.find(t => t.id === id)).filter(Boolean);
              return (
                <button
                  key={`${issue.code}-${issue.ids.join(",")}-${idx}`}
                  type="button"
                  onClick={() => revealTask(issue.ids[0])}
                  className={
                    "w-full text-left border rounded-lg px-3 py-2 hover:shadow-xs " +
                    (isError ? "border-red-200 bg-red-50 hover:bg-red-100/60" : "border-amber-200 bg-amber-50 hover:bg-amber-100/60")
                  }
                >
                  <div className="text-xs font-medium text-slate-700 flex items-center gap-1.5 flex-wrap">
                    <span className={"text-[10px] leading-none px-1.5 py-0.5 rounded-sm border " + (isError ? "bg-white text-red-700 border-red-200" : "bg-white text-amber-700 border-amber-200")}>{kind}</span>
                    {issue.code === "dependency-cycle"
                      ? <span>{t("dependencyIssues.cycleTargets", { count: target.length })}</span>
                      : target.map(t => (
                        <span key={t.id}>
                          {wbsNoById.get(t.id) && <span className="font-mono text-slate-400 mr-1">{wbsNoById.get(t.id)}</span>}
                          {t.name}
                        </span>
                      ))}
                  </div>
                  <div className={"mt-1 text-[11px] " + (isError ? "text-red-700" : "text-amber-700")}>{formatDependencyIssueMessage(t, issue)}</div>
                </button>
              );
            })}
          </div>
          <div className="flex justify-end gap-2 px-4 py-3 border-t border-slate-100 shrink-0">
            <IconBtn label={t("common.close")} onClick={() => setDependencyIssuesOpen(false)} small />
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
