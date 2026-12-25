/* =========================================================================================
   WBS ツリー・ヘルパー
   ========================================================================================= */

/**
 * @typedef {Object} Task
 * WBSのフラット配列内の1要素。グループ（親タスク）専用のフィールドは無く、
 * 他のタスクから parentId で参照されているかどうかだけでグループ／リーフを判定する（isGroupId 参照）。
 * @property {string} id
 * @property {string} name
 * @property {string|null} parentId - 親タスクのID。ルート直下は null
 * @property {number} order - 同じ親の兄弟内での表示順
 * @property {string} [startDate] - 開始日（YYYY-MM-DD）。手入力またはCPM/平準化による書き戻し
 * @property {number} [duration] - 工数（人日、小数可）。マイルストーンは常に0
 * @property {string|null} [assigneeId] - 担当リソースのID
 * @property {string[]} [sprintIds] - 紐付けるスプリントのID一覧（複数可、グループには設定しない）
 * @property {number} [progress] - 進捗率（0〜100）。>0 は着手済み扱いで自動スケジューリング対象外
 * @property {import("./deps.js").Dependency[]} [predecessors] - 先行タスク一覧（グループに設定すると配下リーフに伝播する）
 * @property {boolean} [milestone] - マイルストーンかどうか
 * @property {"flexible"|"fixed"} [milestoneMode] - flexible=依存関係から順算 / fixed=期日から逆算
 * @property {string} [fixedDate] - milestoneMode "fixed" の場合の固定期日
 * @property {number} [savedDuration] - マイルストーン化する前の工数の退避値（トグルで復元用）
 * @property {Object} [recurrence] - 日/週/月単位の繰り返し。startDate起点の通常リーフのみ
 * @property {Object<string, Object>} [occurrenceOverrides] - 元の予定日をキーとする各回の固定日程・依存関係・progress（0〜100）・skipped（boolean）の修正
 * @property {string} [notes] - メモ（詳細パネルでのみ編集）
 * @property {number} [diagX] - ネットワーク図でのドラッグ後のx座標（未指定なら自動レイアウト）
 * @property {number} [diagY] - ネットワーク図でのドラッグ後のy座標
 */

let uidCounter = 1;
export function uid(prefix) { return `${prefix}_${(uidCounter++).toString(36)}_${Math.random().toString(36).slice(2, 7)}`; }

/**
 * 旧形式（単一スプリントの `sprintId`）で保存されたタスク配列を、現行の `sprintIds`（配列）形式に変換する。
 * `sprintIds` が既に存在するタスクはそのまま通す。ブラウザ保存・バージョン復元・共有用HTMLの
 * 読み込みで変換する。通常のJSON・連携JSON・CLIは値を保持し、参照整合性の検証で警告する。
 * @param {Task[]} tasks
 * @returns {Task[]}
 */
export function migrateSprintIds(tasks) {
  return (tasks || []).map(t => {
    if (Array.isArray(t.sprintIds)) return t;
    if (t.sprintId) { const { sprintId, ...rest } = t; return { ...rest, sprintIds: [sprintId] }; }
    return t;
  });
}

/** id が「グループ（配下に子タスクを持つ親タスク）」かどうかを判定する。
 *  グループ専用のエンティティは存在せず、他のタスクから parentId で参照されているかだけで判定する。
 * @param {Task[]} tasks
 * @param {string} id
 * @returns {boolean} */
export function isGroupId(tasks, id) { return tasks.some(t => t.parentId === id); }

/**
 * WBS階層（parentId）をアウトライン順に展開し、階層情報を付与したフラット配列にする。
 * 折りたたまれたグループの配下は結果に含めない。
 * @param {Task[]} tasks
 * @param {Set<string>} collapsed - 折りたたみ中のグループIDの集合
 * @returns {Array<Task & {level: number, wbsNo: string, hasChildren: boolean, taskNo: number}>}
 */
export function buildFlatList(tasks, collapsed) {
  const byParent = new Map();
  tasks.forEach(t => {
    const key = t.parentId || "__root__";
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key).push(t);
  });
  for (const arr of byParent.values()) arr.sort((a, b) => a.order - b.order);

  const flat = [];
  function walk(parentKey, level, wbsPrefix) {
    const children = byParent.get(parentKey) || [];
    children.forEach((t, idx) => {
      const wbsNo = wbsPrefix ? `${wbsPrefix}.${idx + 1}` : `${idx + 1}`;
      const hasChildren = (byParent.get(t.id) || []).length > 0;
      flat.push({ ...t, level, wbsNo, hasChildren });
      if (hasChildren && !collapsed.has(t.id)) walk(t.id, level + 1, wbsNo);
    });
  }
  walk("__root__", 0, "");
  flat.forEach((t, i) => (t.taskNo = i + 1));
  return flat;
}

/** インデント先は、同じ親の直前の行。手前の兄弟の子孫は読み飛ばし、親の行で止まる。 */
export function previousSibling(flat, id) {
  const index = flat.findIndex(t => t.id === id);
  if (index <= 0) return null;
  const level = flat[index].level;
  for (let i = index - 1; i >= 0; i--) {
    if (flat[i].level < level) break;
    if (flat[i].level === level) return flat[i];
  }
  return null;
}

export function allDescendantIds(tasks, rootId) {
  const children = new Map();
  for (const task of tasks) {
    if (!children.has(task.parentId)) children.set(task.parentId, []);
    children.get(task.parentId).push(task.id);
  }
  const out = [];
  const stack = [rootId];
  while (stack.length) {
    for (const id of children.get(stack.pop()) || []) {
      out.push(id);
      stack.push(id);
    }
  }
  return out;
}

/** Preview the exact edit, including hidden descendants and dependencies in
 * dormant occurrence overrides. Count stored links on surviving tasks only. */
export function prepareTaskRemoval(tasks, rootId) {
  const removed = new Set([rootId, ...allDescendantIds(tasks, rootId)]);
  let links = 0, affected = 0;
  function prune(record) {
    if (!record.predecessors?.some(dep => removed.has(dep.id))) return record;
    const predecessors = record.predecessors.filter(dep => !removed.has(dep.id));
    links += record.predecessors.length - predecessors.length;
    // Explicit [] on an occurrence must not start inheriting the series again.
    return { ...record, predecessors };
  }
  const remaining = tasks.filter(task => !removed.has(task.id)).map(task => {
    let next = prune(task);
    let overrides;
    for (const [date, override] of Object.entries(task.occurrenceOverrides || {})) {
      const cleaned = prune(override);
      if (cleaned === override) continue;
      overrides ??= { ...task.occurrenceOverrides };
      overrides[date] = cleaned;
    }
    if (overrides) next = { ...next, occurrenceOverrides: overrides };
    if (next !== task) affected++;
    return next;
  });
  return { removed, remaining, links, affected };
}

/** タスクの祖先グループ（親・祖父母…）を配列で返す。
 *  インポートしたJSON等で親子関係が循環している場合も無限ループしないよう、一度辿ったIDで打ち切る
 *  （親子関係の循環自体は CLI の validate が parent-cycle として報告する）。 */
export function ancestorChain(byId, id) {
  const out = [];
  const seen = new Set([id]);
  let cur = byId[id];
  while (cur && cur.parentId && !seen.has(cur.parentId)) {
    seen.add(cur.parentId);
    cur = byId[cur.parentId];
    if (cur) out.push(cur);
  }
  return out;
}
/** リーフタスクの「実効的な先行タスク」一覧を返す：自分自身の先行タスクに加え、
 *  祖先グループ（親・祖父母…）に設定された先行タスクも合成する。
 *  グループのレベルで設定した依存関係は、その配下の全リーフタスクへ自動的に伝播する。
 *  自分自身や自分の祖先を参照している場合は循環になるため除外する。
 * @param {Record<string, Task>} byId - タスクID -> Task
 * @param {Task} leaf
 * @returns {import("./deps.js").Dependency[]}
 */
export function effectivePredecessors(byId, leaf) {
  const chain = [leaf, ...ancestorChain(byId, leaf.id)];
  const chainIds = new Set(chain.map(x => x.id));
  const merged = chain.flatMap(x => x.predecessors || []);
  return merged.filter(dep => !chainIds.has(dep.id));
}
