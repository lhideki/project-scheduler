/* =========================================================================================
   window.storage ラッパー
   ========================================================================================= */
// このツールは利用者のローカルブラウザ上でスタンドアロンのHTMLとして動かす想定のため、
// window.storage を localStorage を使った同期的な実装で用意する（同名の永続化APIを
// 提供するホスト環境に埋め込まれた場合はそちらを優先し、上書きしない）。
let browserStorage;
if (typeof window !== "undefined" && !window.storage) {
  browserStorage = {
    async get(key) {
      const v = window.localStorage.getItem(key);
      return v !== null ? { value: v } : null;
    },
    async set(key, value) {
      try {
        window.localStorage.setItem(key, value);
        return true;
      } catch (e) {
        return false;
      }
    },
  };
  window.storage = browserStorage;
}
export async function storageGet(key) {
  const result = await storageRead(key);
  return result.status === "loaded" ? result.value : null;
}
// 起動時は「データなし」と「読めなかった」を区別し、読めない保存データを上書きしない。
function parseStoredValue(value) {
  if (value === null) return { status: "missing" };
  try { return { status: "loaded", value: JSON.parse(value) }; }
  catch { return { status: "failed" }; }
}
export async function storageRead(key) {
  try {
    const r = await window.storage.get(key, false);
    return r == null ? { status: "missing" } : { status: "loaded", value: JSON.parse(r.value) };
  } catch (e) { return { status: "failed" }; }
}
export async function storageSet(key, value) {
  // ホスト提供APIの void / オブジェクト形式の成功応答を維持し、明示的な false を失敗とする。
  try { return (await window.storage.set(key, JSON.stringify(value), false)) !== false; }
  catch (e) { return false; }
}

// A browser plan is a pair of localStorage entries. Remember their exact
// contents so a tab based on an earlier revision cannot overwrite either one.
// Hosts can implement an unrelated asynchronous store. Keep their existing API.
const projectKeys = ["pm_project", "pm_versions"];
const reloadKey = "pm_reload_pending_v1";
const fileReloadKey = "pm_saved_file_reload_v1";
// A live editor can still repair a failed rollback. Do not store another
// copy of the plan or block that editor from taking the normal save lock.
const incompleteLock = "project-scheduler:pm_project:pm_versions:incomplete";
// Raw saved values are always strings or null. These numeric markers only
// describe duplicate data in a quota-limited, same-tab retry. Older readers
// reject the retry because neither marker can match a saved value.
const sameAsEdit = 0;
const beforeNewVersion = 1;
export function createProjectStorage() {
  const local = window.storage === browserStorage;
  const directFile = local && window.location?.protocol === "file:";
  // If even reading localStorage fails, a later retry may only initialize
  // empty keys. An existing plan must first be loaded by a fresh page.
  let previous = projectKeys.map(() => null);
  let conflict = false;
  let waitingForWrite = false;
  let partialWrite = false;
  let releaseIncomplete;
  let fileUpdates;
  const current = () => projectKeys.map(key => window.localStorage.getItem(key));

  function markIncomplete() {
    partialWrite = true;
    try {
      const locks = window.navigator?.locks;
      if (!locks?.query || releaseIncomplete) return;
      const pending = new Promise(resolve => { releaseIncomplete = resolve; });
      // Request the marker before leaving the save lock. A new reader can
      // see the request even if this tab has not run its callback yet.
      locks.request(incompleteLock, () => pending).catch(() => {});
    } catch { /* Keep the local warning and the same-tab reload fallback. */ }
  }

  function clearIncomplete() {
    partialWrite = false;
    releaseIncomplete?.();
    releaseIncomplete = undefined;
  }

  async function readPair() {
    const locks = window.navigator?.locks;
    if (locks?.query) {
      const { held, pending } = await locks.query();
      if ([...held, ...pending].some(lock => lock.name === incompleteLock)) return null;
    }
    return current();
  }

  function changed() {
    if (!conflict) {
      const values = current();
      conflict = values.some((value, i) => value !== previous[i]);
      if (conflict) clearIncomplete();
    }
    return conflict;
  }

  // Use one origin-wide Web Lock for both storage keys. Recheck the saved
  // pair inside the lock, including after waiting for another tab to finish.
  function withLock(action) {
    const locks = window.navigator?.locks;
    return locks?.request ? locks.request("project-scheduler:pm_project:pm_versions", action) : action();
  }

  function writePair(project, versions, edited) {
    let written;
    try {
      // The storage event may arrive after a queued save or not at all.
      // Keep this check and the native writes in the same synchronous turn.
      const values = [JSON.stringify(project), JSON.stringify(versions)];
      if (changed()) return "conflict";
      // Deleting a version can free the space needed to save a longer plan.
      // Write the smaller history first only when the plan is growing.
      const freeSpaceFirst = values[0].length > (previous[0]?.length ?? 0)
        && values[1].length < (previous[1]?.length ?? 0);
      for (const i of freeSpaceFirst ? [1, 0] : [0, 1]) {
        if (previous[i] === values[i]) continue;
        const key = projectKeys[i];
        window.localStorage.setItem(key, values[i]);
        written = { key, index: i, original: previous[i] };
        previous[i] = values[i];
      }
      clearIncomplete();
      return "saved";
    } catch {
      // A failed second write would mix two revisions of the saved pair.
      // Restore the first key only if both values still match our own writes.
      if (written) {
        try {
          if (changed()) return "conflict";
          const { key, index, original } = written;
          if (original === null) window.localStorage.removeItem(key);
          else window.localStorage.setItem(key, original);
          previous[index] = original;
          written = null;
        } catch {
          // Storage can become inaccessible. Keep the partial state for
          // conflict detection, notification and a later explicit retry.
          // A confirmed reload must not mistake that pair for a full save.
          markIncomplete();
        }
      }
      return "failed";
    } finally {
      // Never share a plan, identifier or digest. Even a partial write can
      // leave another editor stale, but opening an unchanged file must not.
      if (edited && written) {
        try { fileUpdates?.postMessage("changed"); } catch { /* Optional hint only. */ }
      }
    }
  }

  return {
    directFile,
    // This is a warning, not a recovery snapshot. On a confirmed reload
    // remember ONLY the navigation entry and time, never plan or history data.
    rememberSavedFile(event) {
      if (!directFile || !event.isTrusted || event.activation?.navigationType !== "reload") return;
      try {
        const entry = window.navigation?.currentEntry?.id;
        if (entry) window.sessionStorage.setItem(fileReloadKey, JSON.stringify({ entry, at: Date.now() }));
      } catch { /* Optional hint. Never interfere with a reload or a pending retry. */ }
    },
    takeSavedFileHint() {
      if (!directFile) return false;
      try {
        const raw = window.sessionStorage.getItem(fileReloadKey);
        if (raw === null) return false;
        window.sessionStorage.removeItem(fileReloadKey);
        const { entry, at } = JSON.parse(raw);
        const age = Date.now() - at;
        return !!entry && entry === window.navigation?.currentEntry?.id &&
          window.performance?.getEntriesByType("navigation")[0]?.type === "reload" &&
          Number.isFinite(at) && age >= 0 && age <= 30000;
      } catch { return false; }
    },
    get incomplete() { return partialWrite; },
    async read() {
      if (!local) return Promise.all(projectKeys.map(storageRead));
      try {
        const pair = await withLock(readPair);
        if (!pair) {
          conflict = true;
          return projectKeys.map(() => ({ status: "incomplete" }));
        }
        previous = pair;
        // Parse separately. One corrupt string must not hide the other or
        // change the raw pair used for conflict detection on explicit retry.
        return previous.map(parseStoredValue);
      } catch {
        return projectKeys.map(() => ({ status: "failed" }));
      }
    },
    async write({ project, versions }, { edited = true } = {}) {
      if (!local) {
        const results = await Promise.all([storageSet("pm_project", project), storageSet("pm_versions", versions)]);
        return results.every(Boolean) ? "saved" : "failed";
      }
      try {
        waitingForWrite = true;
        return await withLock(() => writePair(project, versions, edited));
      } catch { return "failed"; }
      finally { waitingForWrite = false; }
    },
    // An unloading document can lose a queued lock request. Never bypass the
    // lock. Only stage a retry for this tab's current history entry.
    stageReload(edit, { downloadOnly = false } = {}) {
      if (!local || (!downloadOnly && (conflict || (!waitingForWrite && !partialWrite)))) return;
      try {
        const entry = window.navigation?.currentEntry?.id;
        if (!entry || !window.navigator?.locks?.request) return;
        // A settled failure or paused editor has no permission to retry.
        // Omit the base entirely so older readers also reject this as a write.
        if (downloadOnly) {
          window.sessionStorage.setItem(reloadKey, JSON.stringify({ entry, at: Date.now(), edit, downloadOnly }));
          return;
        }
        const note = { entry, at: Date.now(), previous, edit };
        try {
          window.sessionStorage.setItem(reloadKey, JSON.stringify(note));
        } catch (error) {
          if (error?.name !== "QuotaExceededError") return;
          // Save version prepends a snapshot. Keep the complete edit and
          // omit only data from which the original strings can be rebuilt.
          const parts = [edit.project, edit.versions];
          const compact = previous.map((raw, i) => raw === JSON.stringify(parts[i]) ? sameAsEdit : raw);
          if (compact[1] !== sameAsEdit && edit.versions.length > 1 &&
              previous[1] === JSON.stringify(edit.versions.slice(1))) {
            compact[1] = beforeNewVersion;
          }
          if (compact.includes(sameAsEdit) || compact[1] === beforeNewVersion) {
            window.sessionStorage.setItem(reloadKey, JSON.stringify({ ...note, previous: compact }));
          }
        }
      } catch { /* Optional, limited by session storage availability and quota. */ }
    },
    takeReload({ onConflict, onDownload } = {}) {
      if (!local) return;
      try {
        const raw = window.sessionStorage.getItem(reloadKey);
        if (raw === null) return;
        window.sessionStorage.removeItem(reloadKey);
        const { entry, at, previous: base, edit, downloadOnly } = JSON.parse(raw);
        const age = Date.now() - at;
        if (!entry || entry !== window.navigation?.currentEntry?.id ||
            window.performance?.getEntriesByType("navigation")[0]?.type !== "reload" ||
            !Number.isFinite(at) || age < 0 || age > 30000 || !window.navigator?.locks?.request) return;
        // Only offer complete snapshots. Never fill missing fields from the sample.
        const project = edit?.project;
        if (typeof project?.projectName !== "string" || typeof project.levelingOn !== "boolean" ||
            !Array.isArray(project.tasks) || !Array.isArray(project.resources) || !Array.isArray(project.sprints) ||
            !Array.isArray(project.calendarExceptions) || !Array.isArray(edit.versions)) return;
        const differs = () => previous[0] !== JSON.stringify(project) || previous[1] !== JSON.stringify(edit.versions);
        if (downloadOnly !== undefined) {
          if (downloadOnly === true && base === undefined && onDownload && differs()) onDownload(edit);
          return;
        }
        // Both strings were just read under the ordinary project lock. A newer
        // save in either key wins, even when no storage event was delivered.
        if (!Array.isArray(base) || base.length !== previous.length) return;
        // Rebuild each original before comparing. A changed byte in either
        // key still invalidates the retry, even for a duplicate history.
        if (base[0] === sameAsEdit) base[0] = JSON.stringify(edit?.project);
        if (base[1] === sameAsEdit) base[1] = JSON.stringify(edit?.versions);
        if (base[1] === beforeNewVersion && Array.isArray(edit?.versions) && edit.versions.length > 1) {
          base[1] = JSON.stringify(edit.versions.slice(1));
        }
        if (base.some(raw => raw !== null && typeof raw !== "string")) return;
        if (previous.every((raw, i) => raw === base[i])) return edit;
        // A newer save wins. Offer the interrupted edit only if it isn't already saved.
        if (onConflict && differs()) onConflict(edit);
      } catch { /* Always prefer the stored plan over an unusable retry. */ }
    },
    watch(onConflict) {
      if (!local) return;
      // A save can deliver separate storage events for the two keys or a
      // rollback. Check the pair on the next turn, never a single event value.
      // Every write still checks both keys synchronously before touching them.
      let watching = true;
      let pending;
      async function checkSavedPair() {
        pending = undefined;
        try {
          await withLock(() => {
            if (watching && changed()) onConflict();
          });
        } catch { /* Report blocked reads on the next save. */ }
      }
      function check(event) {
        if (event.key !== null && !projectKeys.includes(event.key)) return;
        try {
          if (event.storageArea === window.localStorage && pending === undefined) {
            pending = setTimeout(checkSavedPair, 0);
          }
        } catch { /* A blocked storage read is reported by the next save. */ }
      }
      window.addEventListener("storage", check);
      // file: tabs may see different localStorage values and no storage event.
      // Listen only for saves from other copies of this same local HTML.
      try {
        if (window.location?.protocol === "file:" && window.BroadcastChannel) {
          fileUpdates = new window.BroadcastChannel("project-scheduler:" + window.location.pathname);
          fileUpdates.onmessage = event => {
            if (event.data !== "changed" || conflict) return;
            conflict = true;
            clearIncomplete();
            onConflict();
          };
        }
      } catch { /* Some browsers disable channels for local files. */ }
      return () => {
        watching = false;
        clearTimeout(pending);
        window.removeEventListener("storage", check);
        fileUpdates?.close();
        fileUpdates = undefined;
      };
    },
  };
}
