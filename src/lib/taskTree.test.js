import { describe, it, expect } from "vitest";
import {
  migrateSprintIds, isGroupId, buildFlatList, previousSibling, allDescendantIds, prepareTaskRemoval, ancestorChain, effectivePredecessors,
} from "./taskTree.js";

function makeTasks() {
  // g1
  //   t1
  //   t2 (dep: t1)
  //     t2a (leaf, under a group that also has predecessors)
  // g2
  //   t3
  return [
    { id: "g1", name: "G1", parentId: null, order: 0 },
    { id: "t1", name: "T1", parentId: "g1", order: 0 },
    { id: "t2", name: "T2 group", parentId: "g1", order: 1, predecessors: [{ id: "t1", type: "FS", lag: 0 }] },
    { id: "t2a", name: "T2a", parentId: "t2", order: 0 },
    { id: "g2", name: "G2", parentId: null, order: 1 },
    { id: "t3", name: "T3", parentId: "g2", order: 0 },
  ];
}

describe("isGroupId", () => {
  it("子タスクを持つIDはグループと判定する", () => {
    const tasks = makeTasks();
    expect(isGroupId(tasks, "g1")).toBe(true);
    expect(isGroupId(tasks, "t2")).toBe(true); // t2aの親でもある
    expect(isGroupId(tasks, "t1")).toBe(false);
    expect(isGroupId(tasks, "t2a")).toBe(false);
  });
});

describe("previousSibling", () => {
  it("先頭の子は、別グループに同じ深さの行があっても移動できない", () => {
    const flat = buildFlatList(makeTasks(), new Set());
    expect(previousSibling(flat, "t3")).toBeNull();
    expect(previousSibling(flat, "g1")).toBeNull();
    expect(previousSibling(flat, "missing")).toBeNull();
    expect(previousSibling(flat, "t2")?.id).toBe("t1");
  });

  it("展開状態やルートのparentIdの省略にかかわらず、直前の兄弟を選ぶ", () => {
    const tasks = makeTasks();
    delete tasks[0].parentId;
    for (const collapsed of [new Set(), new Set(["g1"])]) {
      const flat = buildFlatList(tasks, collapsed);
      expect(previousSibling(flat, "g2")?.id).toBe("g1");
    }
  });
});

describe("buildFlatList", () => {
  it("アウトライン順にWBS番号・階層・taskNoを付与する", () => {
    const flat = buildFlatList(makeTasks(), new Set());
    expect(flat.map(t => [t.id, t.wbsNo, t.level, t.taskNo])).toEqual([
      ["g1", "1", 0, 1],
      ["t1", "1.1", 1, 2],
      ["t2", "1.2", 1, 3],
      ["t2a", "1.2.1", 2, 4],
      ["g2", "2", 0, 5],
      ["t3", "2.1", 1, 6],
    ]);
  });

  it("折りたたまれたグループの配下は除外する", () => {
    const flat = buildFlatList(makeTasks(), new Set(["t2"]));
    expect(flat.map(t => t.id)).toEqual(["g1", "t1", "t2", "g2", "t3"]);
    expect(flat.find(t => t.id === "t2").hasChildren).toBe(true);
  });

  it("同じ親内はorderでソートする", () => {
    const tasks = [
      { id: "a", name: "A", parentId: null, order: 1 },
      { id: "b", name: "B", parentId: null, order: 0 },
    ];
    expect(buildFlatList(tasks, new Set()).map(t => t.id)).toEqual(["b", "a"]);
  });
});

describe("allDescendantIds", () => {
  it("配下の全孫要素までを収集する", () => {
    const ids = allDescendantIds(makeTasks(), "g1");
    expect(new Set(ids)).toEqual(new Set(["t1", "t2", "t2a"]));
  });
  it("配下が無ければ空配列", () => {
    expect(allDescendantIds(makeTasks(), "t1")).toEqual([]);
  });
});

describe("prepareTaskRemoval", () => {
  it("counts external dependencies once per stored link and preserves unrelated task fields", () => {
    const dep = id => ({ id, type: "FS", lag: 0 });
    const tasks = makeTasks();
    const other = tasks.at(-1);
    other.predecessors = [dep("t2a"), dep("g1"), dep("g2")];
    other.occurrenceOverrides = {
      "2027-04-01": { predecessors: [dep("t1")], skipped: true },
      "2027-04-02": { progress: 30 },
    };
    const before = structuredClone(tasks);
    const edit = prepareTaskRemoval(tasks, "g1");
    expect(edit.removed).toEqual(new Set(["g1", "t1", "t2", "t2a"]));
    expect(edit.links).toBe(3);
    expect(edit.affected).toBe(1);
    expect(edit.remaining[0]).toBe(tasks[4]);
    expect(edit.remaining[1].predecessors).toEqual([dep("g2")]);
    expect(edit.remaining[1].occurrenceOverrides).toEqual({
      "2027-04-01": { predecessors: [], skipped: true },
      "2027-04-02": { progress: 30 },
    });
    expect(tasks).toEqual(before);
  });

  it("indexes parents once even when thousands of rows are hidden", () => {
    let reads = 0;
    const tasks = Array.from({ length: 3000 }, (_, i) => ({
      id: String(i), get parentId() { reads++; return i ? "0" : null; },
    }));
    const edit = prepareTaskRemoval(tasks, "0");
    expect(edit.removed.size).toBe(tasks.length);
    expect(reads).toBeLessThan(4 * tasks.length);
  });
});

describe("ancestorChain", () => {
  it("親→祖父母の順で祖先を返す", () => {
    const tasks = makeTasks();
    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    const chain = ancestorChain(byId, "t2a");
    expect(chain.map(t => t.id)).toEqual(["t2", "g1"]);
  });
  it("ルート直下タスクは空配列", () => {
    const tasks = makeTasks();
    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    expect(ancestorChain(byId, "g1")).toEqual([]);
  });
  it("親子関係が循環していても無限ループせず、一巡した時点で打ち切る", () => {
    const byId = {
      a: { id: "a", parentId: "b" },
      b: { id: "b", parentId: "a" },
      leaf: { id: "leaf", parentId: "a" },
    };
    expect(ancestorChain(byId, "leaf").map(t => t.id)).toEqual(["a", "b"]);
    expect(ancestorChain(byId, "a").map(t => t.id)).toEqual(["b"]);
  });
});

describe("effectivePredecessors", () => {
  it("自身の先行タスクに加え、祖先グループの先行タスクも合成する", () => {
    const tasks = [
      { id: "g1", name: "G1", parentId: null, order: 0, predecessors: [{ id: "ext", type: "FS", lag: 0 }] },
      { id: "leaf", name: "leaf", parentId: "g1", order: 0, predecessors: [{ id: "other", type: "SS", lag: 1 }] },
    ];
    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    const eff = effectivePredecessors(byId, tasks[1]);
    expect(eff).toEqual(expect.arrayContaining([
      { id: "other", type: "SS", lag: 1 },
      { id: "ext", type: "FS", lag: 0 },
    ]));
    expect(eff).toHaveLength(2);
  });

  it("自分自身や祖先を参照する循環依存は除外する", () => {
    const tasks = [
      { id: "g1", name: "G1", parentId: null, order: 0, predecessors: [{ id: "leaf", type: "FS", lag: 0 }] },
      { id: "leaf", name: "leaf", parentId: "g1", order: 0, predecessors: [{ id: "g1", type: "FS", lag: 0 }] },
    ];
    const byId = Object.fromEntries(tasks.map(t => [t.id, t]));
    expect(effectivePredecessors(byId, tasks[1])).toEqual([]);
  });
});

describe("migrateSprintIds", () => {
  it("旧形式のsprintIdをsprintIds配列へ変換する", () => {
    const out = migrateSprintIds([{ id: "t1", sprintId: "sp1" }]);
    expect(out).toEqual([{ id: "t1", sprintIds: ["sp1"] }]);
  });
  it("既にsprintIdsを持つタスクはそのまま通す", () => {
    const out = migrateSprintIds([{ id: "t1", sprintIds: ["sp1", "sp2"] }]);
    expect(out).toEqual([{ id: "t1", sprintIds: ["sp1", "sp2"] }]);
  });
  it("どちらも無いタスクはそのまま通す", () => {
    const out = migrateSprintIds([{ id: "t1" }]);
    expect(out).toEqual([{ id: "t1" }]);
  });
  it("未指定/空配列はそのまま空配列を返す", () => {
    expect(migrateSprintIds(undefined)).toEqual([]);
    expect(migrateSprintIds([])).toEqual([]);
  });
});
