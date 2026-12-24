import { isRecurringTask } from "./recurrence.js";

/**
 * WBSの表示順に基づく行のドロップ先。rowPosition はヘッダーを除いた
 * 行単位のポインタ位置（0.5 なら1行目中央）。非表示の行は移動単位に含まれるが、
 * ドロップ先の候補にはならない。元の親子関係はドラッグした行以外は変更しない。
 */
export function resolveRowDrop(flat, dragId, rowPosition) {
  if (!Number.isFinite(rowPosition)) return null;
  const from = flat.findIndex(t => t.id === dragId);
  if (from === -1) return null;
  const source = flat[from];
  let end = from + 1;
  while (end < flat.length && flat[end].level > source.level) end++;

  // クリックだけで最後の子が親から外れたり、配下へのドロップでグループが
  // 手前に移動したりしないよう、挿入位置に丸める前に元の表示範囲を除く。
  if (rowPosition >= from && rowPosition < end) return null;
  const insertIndex = Math.max(0, Math.min(flat.length, Math.round(rowPosition)));
  const rest = flat.slice(0, from).concat(flat.slice(end));
  const index = insertIndex > from ? insertIndex - (end - from) : insertIndex;
  const before = rest[index - 1];
  const after = rest[index];
  let targetParentId;
  if (!before) targetParentId = after ? after.parentId : null;
  else if (!after || before.parentId === after.parentId) targetParentId = before.parentId;
  else if (before.level < after.level) targetParentId = before.id;
  else targetParentId = after.parentId;

  // 隣の行で離しても実際の位置が変わらないときは履歴や並び順に触れない。
  if (index === from && targetParentId === source.parentId) return null;
  const parent = targetParentId ? rest.find(t => t.id === targetParentId) : null;
  if (targetParentId && (!parent || isRecurringTask(parent))) return null;
  let siblingInsertPos = 0;
  for (let i = 0; i < index; i++) {
    if (rest[i].parentId === targetParentId) siblingInsertPos++;
  }
  return { insertIndex, targetParentId, siblingInsertPos, level: parent ? parent.level + 1 : 0 };
}
