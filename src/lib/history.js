export const TASK_HISTORY_LIMIT = 100;

export function createTaskHistory(tasks) {
  return { past: [], present: tasks, future: [] };
}

// Task data is JSON-shaped. Compare changed records by value, including dependencies and
// sprint arrays, so typing back the original value or re-parsing a cell is a genuine no-op.
function sameValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && sameValue(a[key], b[key]));
}

function commitEdit(state) {
  if (!state.edit) return state;
  const { edit, ...committed } = state;
  if (sameValue(edit.before, state.present)) return { ...committed, present: edit.before };
  return {
    past: [...state.past, edit.before].slice(-TASK_HISTORY_LIMIT),
    present: state.present,
    future: [],
  };
}

// Resources and sprints are outside task Undo. Drop only the removed link
// from all task states, including tasks that exist solely in Undo or Redo.
// Saved project versions own their historical resources and stay intact.
function removeAssignment(state, { type, id }) {
  const current = commitEdit(state);
  const replacements = new Map();
  function clean(task) {
    if (replacements.has(task)) return replacements.get(task);
    let next = task;
    if (type === "remove-resource") {
      if (task.assigneeId === id) next = { ...task, assigneeId: null };
    } else if (task.sprintIds?.includes(id) || task.sprintId === id) {
      next = { ...task, sprintIds: (task.sprintIds || []).filter(value => value !== id) };
      if (next.sprintId === id) delete next.sprintId;
    }
    replacements.set(task, next);
    return next;
  }
  function cleanSnapshot(tasks) {
    const next = tasks.map(clean);
    return next.some((task, i) => task !== tasks[i]) ? next : tasks;
  }
  const present = cleanSnapshot(current.present);
  // Older JSON can omit an empty assignment instead of using null or [].
  const empty = type === "remove-resource" ? { assigneeId: null } : { sprintIds: [] };
  function equivalent(left, right) {
    return left.length === right.length && left.every((task, i) =>
      task === right[i] || sameValue({ ...empty, ...task }, { ...empty, ...right[i] }));
  }
  // Scan from the present outwards so an assignment-only change does not
  // leave a button that appears to do nothing.
  function distinct(states) {
    const result = [];
    let previous = present;
    for (const tasks of states) {
      const next = cleanSnapshot(tasks);
      if (!equivalent(previous, next)) {
        result.push(next);
        previous = next;
      }
    }
    return result;
  }
  return { past: distinct([...current.past].reverse()).reverse(), present, future: distinct(current.future) };
}

export function canUndoTasks(state) {
  return state.past.length > 0 || !!(state.edit && !sameValue(state.edit.before, state.present));
}

export function canRedoTasks(state) {
  return state.future.length > 0 && !(state.edit && !sameValue(state.edit.before, state.present));
}

/**
 * set is one complete operation (paste, tree edit, scheduling). edit keeps live values
 * for display/autosave but groups changes until commit, another cell, or a complete operation.
 * A committed edit, not a keystroke, consumes one of the latest TASK_HISTORY_LIMIT entries.
 */
export function taskHistoryReducer(state, action) {
  switch (action.type) {
    case "edit": {
      const current = state.edit?.key === action.key ? state : commitEdit(state);
      const next = typeof action.value === "function" ? action.value(current.present) : action.value;
      if (!Array.isArray(next) || sameValue(current.present, next)) return current;
      return {
        ...current,
        present: next,
        edit: current.edit || { key: action.key, before: current.present },
      };
    }
    case "commit":
      return commitEdit(state);
    case "set": {
      const current = commitEdit(state);
      const next = typeof action.value === "function" ? action.value(current.present) : action.value;
      if (!Array.isArray(next) || sameValue(current.present, next)) return current;
      return {
        past: [...current.past, current.present].slice(-TASK_HISTORY_LIMIT),
        present: next,
        future: [],
      };
    }
    case "remove-resource":
    case "remove-sprint":
      return removeAssignment(state, action);
    case "reset":
      return createTaskHistory(Array.isArray(action.value) ? action.value : []);
    case "undo": {
      const current = commitEdit(state);
      if (!current.past.length) return current;
      const previous = current.past[current.past.length - 1];
      return {
        past: current.past.slice(0, -1),
        present: previous,
        future: [current.present, ...current.future],
      };
    }
    case "redo": {
      const current = commitEdit(state);
      if (!current.future.length) return current;
      const next = current.future[0];
      return {
        past: [...current.past, current.present].slice(-TASK_HISTORY_LIMIT),
        present: next,
        future: current.future.slice(1),
      };
    }
    default:
      return state;
  }
}
