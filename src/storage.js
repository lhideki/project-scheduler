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
export function createProjectStorage() {
  const local = window.storage === browserStorage;
  // If even reading localStorage fails, a later retry may only initialize
  // empty keys. An existing plan must first be loaded by a fresh page.
  let previous = projectKeys.map(() => null);
  let conflict = false;
  let fileUpdates;
  const current = () => projectKeys.map(key => window.localStorage.getItem(key));

  function changed() {
    if (!conflict) {
      const values = current();
      conflict = values.some((value, i) => value !== previous[i]);
    }
    return conflict;
  }

  return {
    async read() {
      if (!local) return Promise.all(projectKeys.map(storageRead));
      try {
        previous = current();
        return previous.map(value => value === null ? { status: "missing" } : { status: "loaded", value: JSON.parse(value) });
      } catch {
        return projectKeys.map(() => ({ status: "failed" }));
      }
    },
    async write({ project, versions }, { edited = true } = {}) {
      if (!local) {
        const results = await Promise.all([storageSet("pm_project", project), storageSet("pm_versions", versions)]);
        return results.every(Boolean) ? "saved" : "failed";
      }
      let wrote = false;
      try {
        // The storage event may arrive after a queued save or not at all.
        // Keep this check and the native writes in the same synchronous turn.
        const values = [JSON.stringify(project), JSON.stringify(versions)];
        if (changed()) return "conflict";
        for (const [i, key] of projectKeys.entries()) {
          if (previous[i] === values[i]) continue;
          window.localStorage.setItem(key, values[i]);
          wrote = true;
          previous[i] = values[i]; // Remember successful writes even if the other key fails.
        }
        return "saved";
      } catch {
        return "failed";
      } finally {
        // Never share a plan, identifier or digest. Even a partial write can
        // leave another editor stale, but opening an unchanged file must not.
        if (edited && wrote) {
          try { fileUpdates?.postMessage("changed"); } catch { /* Optional hint only. */ }
        }
      }
    },
    watch(onConflict) {
      if (!local) return;
      function check(event) {
        if (event.key !== null && !projectKeys.includes(event.key)) return;
        try {
          if (event.storageArea === window.localStorage && changed()) onConflict();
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
            onConflict();
          };
        }
      } catch { /* Some browsers disable channels for local files. */ }
      return () => {
        window.removeEventListener("storage", check);
        fileUpdates?.close();
        fileUpdates = undefined;
      };
    },
  };
}
