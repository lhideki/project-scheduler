// Reserve a dependency's normal midpoint when it doesn't cover a node,
// connector handle or earlier label. The caller lays out the rest in a side lane.
export function createLabelReservation(nodes, nodeWidth, nodeHeight) {
  // Nodes and labels span at most two rows. Check only nearby obstacles on drag.
  const rows = new Map();
  const row = y => Math.floor(y / nodeHeight);
  function occupy(left, top, right, bottom) {
    const rect = { left, top, right, bottom };
    for (const key of new Set([row(top), row(bottom)])) {
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(rect);
    }
  }
  for (const { x, y } of nodes) occupy(x, y, x + nodeWidth + 5, y + nodeHeight);

  return function reserve(x, y, width) {
    const left = x - width / 2, right = x + width / 2;
    const top = y - 9, bottom = y + 9;
    if (left < 1 || top < 1) return false;
    // Keep a gap around the label so its border and focus outline remain visible.
    for (const key of new Set([row(top - 2), row(bottom + 2)])) {
      const occupied = rows.get(key)?.some(r =>
        left < r.right + 2 && right > r.left - 2 && top < r.bottom + 2 && bottom > r.top - 2);
      if (occupied) return false;
    }
    occupy(left, top, right, bottom);
    return true;
  };
}
