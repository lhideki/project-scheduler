import { describe, expect, it } from "vitest";
import { buildFlatList } from "./taskTree.js";
import { resolveRowDrop } from "./wbsRowDrop.js";

const row = (id, order, parentId = null) => ({ id, order, parentId });
const tasks = [row("A", 0), row("B", 1), row("C", 0, "B"), row("D", 1, "B"), row("E", 2)];
const flat = buildFlatList(tasks, new Set());
describe("WBS row drops", () => {
  it("ignores the full visible source subtree including the bottom half of its last child", () => {
    for (const y of [1, 1.49, 1.5, 1.98, 2, 2.5, 3, 3.99]) expect(resolveRowDrop(flat, "B", y)).toBeNull();
    for (const [i, task] of flat.entries()) {
      for (const fraction of [0.1, 0.5, 0.9]) expect(resolveRowDrop(flat, task.id, i + fraction)).toBeNull();
    }
    expect(resolveRowDrop(flat, "B", 4.01)).toBeNull();
    expect(resolveRowDrop(flat, "B", 0.99)).toBeNull();
  });
  it("moves a group in either direction and counts only visible rows when collapsed", () => {
    for (const rows of [flat, buildFlatList(tasks, new Set(["B"]))]) {
      expect(resolveRowDrop(rows, "B", 0.2)).toEqual({ insertIndex: 0, targetParentId: null, siblingInsertPos: 0, level: 0 });
      expect(resolveRowDrop(rows, "B", rows.length + 2)).toEqual({ insertIndex: rows.length, targetParentId: null, siblingInsertPos: 2, level: 0 });
    }
  });
  it("allows an explicit drop in the adjacent row to change parents", () => {
    expect(resolveRowDrop(flat, "D", 4.1)).toEqual({ insertIndex: 4, targetParentId: null, siblingInsertPos: 2, level: 0 });
    expect(resolveRowDrop(flat, "E", 1.9)).toEqual({ insertIndex: 2, targetParentId: "B", siblingInsertPos: 0, level: 1 });
    expect(resolveRowDrop(flat, "E", 2.9)).toEqual({ insertIndex: 3, targetParentId: "B", siblingInsertPos: 1, level: 1 });
  });
  it("skips nested descendants and rejects unavailable sources and invalid pointer positions", () => {
    const deep = buildFlatList([...tasks, row("F", 0, "C"), row("G", 0, "F")], new Set());
    expect(resolveRowDrop(deep, "B", 4.1)).toBeNull();
    expect(resolveRowDrop(deep, "C", 5.8)).toEqual({ insertIndex: 6, targetParentId: null, siblingInsertPos: 2, level: 0 });
    expect(resolveRowDrop(flat, "missing", 1)).toBeNull();
    for (const y of [null, NaN, Infinity]) expect(resolveRowDrop(flat, "B", y)).toBeNull();
  });
});
