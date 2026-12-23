import { describe, it, expect } from "vitest";
import {
  taskCellText, taskCellPatch, taskRowText, taskRowPatch, copiedTaskRowPatch,
  taskCellReference, copiedReferencePatch, taskRowSnapshot, copiedReferencesAvailable,
} from "./wbsEditing.js";
import { createAppTranslator } from "./i18n.js";

const resources = [{ id: "r1", name: "佐藤" }, { id: "r2", name: "鈴木" }];
const sprints = [{ id: "s1", name: "Sprint 1" }, { id: "s2", name: "Sprint 2" }];
const idToNo = { p1: "1", p2: "2" };
const noToId = { "1": "p1", "2": "p2" };
const context = { resources, sprints, idToNo, noToId, hasChildren: false };

function task(overrides = {}) {
  return {
    id: "t1", name: "実装", startDate: "2026-08-26", duration: 2.5,
    assigneeId: "r1", sprintIds: ["s1", "s2"], progress: 25,
    predecessors: [{ id: "p1", type: "FS", lag: 1 }],
    ...overrides,
  };
}

describe("WBSクリップボード変換", () => {
  it("同名や別の ID と同じ名前があっても、先頭の担当者やスプリントで代用しない", () => {
    for (const reversed of [false, true]) {
      const items = [{ id: "a", name: "Team" }, { id: "b", name: "Team" }, { id: "c", name: "a" }];
      if (reversed) items.reverse();
      const refs = { resources: items, sprints: items };
      for (const column of ["assignee", "sprint"]) {
        for (const token of ["Team", "a"]) {
          expect(taskCellPatch(task(), column, token, refs)).toEqual({ ok: false, patch: {}, error: "ambiguous-reference" });
        }
      }
      expect(taskCellPatch(task(), "assignee", "b", refs).patch).toEqual({ assigneeId: "b" });
      expect(taskCellPatch(task(), "sprint", "b, c", refs).patch).toEqual({ sprintIds: ["b", "c"] });
      expect(taskCellPatch(task(), "sprint", "b, Team", refs)).toMatchObject({ ok: false, error: "ambiguous-reference" });
    }
  });

  it("区切り記号を含む単一のスプリントを他の複数のスプリントに分割しない", () => {
    const refs = { sprints: [
      { id: "x", name: "A, B" }, { id: "a", name: "A" }, { id: "b", name: "B" },
      { id: "c", name: "C" }, { id: "A;C", name: "Group" }, { id: "aa", name: "AA" },
    ] };
    for (const text of ["A, B", "C、A, B", "A;C", "A, B; C"]) {
      expect(taskCellPatch(task(), "sprint", text, refs)).toEqual({ ok: false, patch: {}, error: "ambiguous-reference" });
    }
    expect(taskCellPatch(task(), "sprint", "x", refs).patch).toEqual({ sprintIds: ["x"] });
    expect(taskCellPatch(task(), "sprint", "a, b", refs).patch).toEqual({ sprintIds: ["a", "b"] });
    expect(taskCellPatch(task(), "sprint", "AA, B", refs).patch).toEqual({ sprintIds: ["aa", "b"] });
    expect(taskCellPatch(task(), "sprint", "; 、,", refs).ok).toBe(false);
    expect(taskCellPatch(task(), "sprint", "", refs).patch).toEqual({ sprintIds: [] });
  });

  it("参照を一意に決定できないTSVは他の列も置換しない", () => {
    const refs = { ...context, sprints: [{ id: "x", name: "Sprint" }, { id: "y", name: "Sprint" }] };
    expect(taskRowPatch(task(), "変更\t2027-04-01\t3\tr2\tSprint\t80", refs))
      .toEqual({ patch: {}, errors: ["sprint"], error: "ambiguous-reference" });
  });

  it("セル値を表示用テキストへ変換する", () => {
    const t = task();
    expect(taskCellText(t, "assignee", context)).toBe("佐藤");
    expect(taskCellText(t, "sprint", context)).toBe("Sprint 1, Sprint 2");
    expect(taskCellText(t, "predecessors", context)).toBe("1FS+1");
  });

  it.each([
    ["1.005", 1.01], ["1.0049999999999997", 1], ["1.0050000000000001", 1.01],
    ["1.015", 1.02], ["0.005", 0.01], ["1e-7", 0], ["0", 0],
  ])("工数 %s を小数点以下2桁へ十進数で四捨五入する", (text, expected) => {
    expect(taskCellPatch(task(), "duration", text, context)).toEqual({ ok: true, patch: { duration: expected } });
  });

  it("日付・数値・担当者・スプリント・進捗・依存関係を検証してpatch化する", () => {
    const t = task();
    expect(taskCellPatch(t, "startDate", "2026-09-01", context)).toEqual({ ok: true, patch: { startDate: "2026-09-01" } });
    expect(taskCellPatch(t, "duration", "3.75", context)).toEqual({ ok: true, patch: { duration: 3.75 } });
    expect(taskCellPatch(t, "assignee", "鈴木", context)).toEqual({ ok: true, patch: { assigneeId: "r2" } });
    expect(taskCellPatch(t, "sprint", "Sprint 2", context)).toEqual({ ok: true, patch: { sprintIds: ["s2"] } });
    expect(taskCellPatch(t, "progress", "80%", context)).toEqual({ ok: true, patch: { progress: 80 } });
    expect(taskCellPatch(t, "predecessors", "2SS-1", context)).toEqual({ ok: true, patch: { predecessors: [{ id: "p2", type: "SS", lag: -1 }] } });
  });

  it("単独の % は進捗を消さず、明示的な空欄と 0% は従来どおり 0 にする", () => {
    const t = task();
    expect(taskCellPatch(t, "progress", " % ", context)).toEqual({ ok: false, patch: {} });
    for (const text of ["", "0%"]) {
      expect(taskCellPatch(t, "progress", text, context)).toEqual({ ok: true, patch: { progress: 0 } });
    }
  });

  it("不正な値とグループの編集不可セルを拒否する", () => {
    const t = task();
    expect(taskCellPatch(t, "startDate", "2026-02-30", context).ok).toBe(false);
    expect(taskCellPatch(t, "duration", "-1", context).ok).toBe(false);
    expect(taskCellPatch(t, "assignee", "不明", context).ok).toBe(false);
    expect(taskCellPatch(t, "progress", "101", context).ok).toBe(false);
    expect(taskCellPatch(t, "duration", "2", { ...context, hasChildren: true }).ok).toBe(false);
  });

  it.each([0.4, 8.96, 70.4, 99.6])("進捗 %s%% をセル・TSV の貼り付けで丸めない", progress => {
    const t = task({ progress });
    expect(taskCellPatch(t, "progress", progress + "%", context).patch).toEqual({ progress });
    expect(taskRowPatch(t, taskRowText(t, context), context).patch.progress).toBe(progress);
  });

  it("マイルストーン固有の値を扱う", () => {
    const milestone = task({ milestone: true, milestoneMode: "fixed", fixedDate: "2026-10-01", duration: 0 });
    expect(taskCellText(milestone, "startDate", context)).toBe("2026-10-01");
    expect(taskCellText(milestone, "assignee", context)).toBe("固定");
    expect(taskCellPatch(milestone, "startDate", "2026-10-02", context).patch).toEqual({ fixedDate: "2026-10-02", startDate: "2026-10-02" });
    expect(taskCellPatch(milestone, "assignee", "柔軟", context).patch).toEqual({ milestoneMode: "flexible" });
    expect(taskCellPatch(milestone, "progress", "完了", context).patch).toEqual({ progress: 100 });

    const flexible = task({ milestone: true, milestoneMode: "flexible", startDate: "2026-08-01", duration: 0 });
    expect(taskCellText(flexible, "assignee", context)).toBe("柔軟");
    const schedule = new Map([[flexible.id, { schedStart: "2026-09-15" }]]);
    expect(taskCellText(flexible, "startDate", { ...context, schedule })).toBe("2026-09-15");
  });

  it("行をTSVで往復変換する", () => {
    const source = task();
    const text = taskRowText(source, context);
    expect(text.split("\t")).toHaveLength(7);
    const result = taskRowPatch(task({ name: "old" }), text, context);
    expect(result.errors).toEqual([]);
    expect(result.patch).toMatchObject({ name: "実装", startDate: "2026-08-26", duration: 2.5, assigneeId: "r1", sprintIds: ["s1", "s2"], progress: 25 });
  });

  it("アプリ内の行貼り付けで構造を変えず、対象種別と互換性のある値だけを返す", () => {
    const source = task({ id: "source", parentId: "g1", order: 4 });
    const target = task({ id: "target", parentId: "g2", order: 1, name: "target" });
    const patch = copiedTaskRowPatch(source, target, false);
    expect(patch).not.toHaveProperty("id");
    expect(patch).not.toHaveProperty("parentId");
    expect(patch).not.toHaveProperty("order");
    expect(patch).toMatchObject({ name: "実装", duration: 2.5, assigneeId: "r1" });
  });

  it("グループ行からリーフへの貼り付けではリーフ固有の値を変更しない", () => {
    const sourceGroup = { id: "g1", name: "グループ", predecessors: [{ id: "p1", type: "FS", lag: 0 }] };
    const target = task({ id: "target", duration: 8, assigneeId: "r2" });
    expect(copiedTaskRowPatch(sourceGroup, target, false, true)).toEqual({
      name: "グループ",
      predecessors: [{ id: "p1", type: "FS", lag: 0 }],
    });
  });
});

describe("行コピーの内容と参照", () => {
  it("貼り付けに必要な値だけを独立して保存し、備考や繰り返しの個別情報を含めない", () => {
    const source = task({
      parentId: "g", notes: "非表示", occurrenceOverrides: { "2027-04-01": { progress: 80 } },
      predecessors: [{ id: "p1", type: "FF", lag: -2, occurrenceDate: "2027-04-02", extra: "非表示" }],
    });
    const copy = taskRowSnapshot(source, context);
    source.sprintIds.pop();
    source.predecessors[0].lag = 7;
    expect(copy).toEqual({
      name: "実装", startDate: "2026-08-26", duration: 2.5, progress: 25, assigneeId: "r1",
      sprintIds: ["s1", "s2"], predecessors: [{ id: "p1", type: "FF", lag: -2, occurrenceDate: "2027-04-02" }],
    });
    expect(Object.keys(taskRowSnapshot(source, { ...context, hasChildren: true })).sort()).toEqual(["name", "predecessors"]);
  });

  it("貼り付け先が行の先行タスクに含まれる場合は他の列や有効な参照だけを適用しない", () => {
    const target = task({ id: "p2" });
    const self = { id: "p2", type: "FS", lag: 0 };
    const valid = { id: "p1", type: "SS", lag: 1 };
    for (const predecessors of [[self], [valid, self]]) {
      const row = taskRowSnapshot(task({ predecessors }), context);
      expect(copiedTaskRowPatch(row, target, false)).toBeNull();
      expect(copiedTaskRowPatch(row, target, true)).toBeNull();
      expect(copiedTaskRowPatch(row, task({ id: "other" }), false).predecessors).toEqual(predecessors);
    }
    expect(copiedTaskRowPatch(task({ predecessors: [] }), target, false).predecessors).toEqual([]);
  });

  it("壊れた行データでは空の名前や割り当てで上書きしない", () => {
    for (const source of [null, {}, task({ predecessors: [null] }), task({ sprintIds: "s1" })]) {
      expect(copiedTaskRowPatch(source, task(), false)).toBeNull();
    }
    // 旧形式の行には構造情報や備考も含まれていた。貼り付ける列は同じ。
    const legacy = copiedTaskRowPatch(task({ name: "", notes: "非表示" }), task(), false);
    expect(legacy.name).toBe("");
    expect(legacy).not.toHaveProperty("notes");
  });

  it("固定期日・柔軟な日付・繰り返しの進捗は表示上のコピー値を使う", () => {
    const withDates = { ...context, schedule: new Map([["t1", { schedStart: "2027-01-12", progress: 43 }]]) };
    const fixed = task({ milestone: true, milestoneMode: "fixed", fixedDate: "2027-01-10" });
    expect(taskRowSnapshot(fixed, withDates)).toMatchObject({ milestone: true, milestoneMode: "fixed", fixedDate: "2027-01-10" });
    const flexible = taskRowSnapshot({ ...fixed, milestoneMode: "flexible" }, withDates);
    expect(flexible.startDate).toBe("2027-01-12");
    expect(flexible).not.toHaveProperty("fixedDate");
    expect(flexible).not.toHaveProperty("assigneeId");
    const recurring = taskRowSnapshot(task({ recurrence: { frequency: "weekly" } }), withDates);
    expect(recurring.progress).toBe(43);
    expect(recurring).not.toHaveProperty("recurrence");
  });

  it("適用する列だけを照合し、削除された先行タスク・担当者・スプリント・特定回を検出する", () => {
    const row = taskRowSnapshot(task(), context);
    const target = task({ id: "dst" });
    const patch = copiedTaskRowPatch(row, target, false);
    expect(copiedReferencesAvailable(target, patch, context)).toBe(true);
    for (const missing of [{ idToNo: {} }, { resources: [] }, { sprints: sprints.slice(0, 1) }]) {
      expect(copiedReferencesAvailable(target, patch, { ...context, ...missing })).toBe(false);
    }
    const group = copiedTaskRowPatch(row, target, true);
    expect(copiedReferencesAvailable(target, group, { ...context, resources: [], sprints: [] })).toBe(true);
    patch.predecessors[0].occurrenceDate = "2027-04-01";
    expect(copiedReferencesAvailable(target, patch, context)).toBe(false);
    const schedule = new Map([["p1", { occurrences: [{ occurrenceDate: "2027-04-01" }] }]]);
    expect(copiedReferencesAvailable(target, patch, { ...context, schedule })).toBe(true);
  });
});

describe("アプリ内の参照セルのコピー", () => {
  it("再採番後もコピーした時点のID・特定回・種別・ラグを貼り付ける", () => {
    const source = task({ predecessors: [
      { id: "p1", type: "FF", lag: -2, occurrenceDate: "2027-04-01" },
      { id: "p2", type: "SS", lag: 3 },
    ] });
    const copied = taskCellReference(source, "predecessors");
    source.predecessors[0].lag = 99;
    const reordered = {
      ...context, idToNo: { p1: "2", p2: "1.1" },
      schedule: new Map([["p1", { occurrences: [{ occurrenceDate: "2027-04-01", startDate: "2027-04-05" }] }]]),
    };
    // A surviving series ID is insufficient when the original occurrence was removed.
    for (const summary of [{}, { occurrences: [{ occurrenceDate: "2027-04-05" }] }]) {
      expect(copiedReferencePatch(task(), copied, { ...reordered, schedule: new Map([["p1", summary]]) })).toBeNull();
    }
    const patch = copiedReferencePatch(task(), copied, reordered);
    expect(taskCellText(patch, "predecessors", reordered)).toBe("2@2027-04-01FF-2, 1.1SS+3");
    expect(patch.predecessors[0]).not.toBe(copied.predecessors[0]);
  });

  it("参照の一部が消えた場合や自己依存になる場合はセル全体を拒否する", () => {
    const copied = taskCellReference(task({ predecessors: [
      { id: "p1", type: "FS", lag: 0 }, { id: "p2", type: "SS", lag: 0 },
    ] }), "predecessors");
    expect(copiedReferencePatch(task(), copied, { ...context, idToNo: { p2: "1" } })).toBeNull();
    expect(copiedReferencePatch(task({ id: "p1" }), copied, context)).toBeNull();
    expect(copiedReferencePatch(task(), { predecessors: [] }, context)).toEqual({ predecessors: [] });
  });

  it("担当者・スプリントは表示名に依存せず、削除済み・編集不可の参照は使わない", () => {
    const source = task({ assigneeId: "r2", sprintIds: ["s2", "s1"] });
    const assignee = taskCellReference(source, "assignee");
    const sprint = taskCellReference(source, "sprint");
    source.sprintIds.reverse();
    expect(copiedReferencePatch(task(), assignee, context)).toEqual({ assigneeId: "r2" });
    expect(copiedReferencePatch(task(), sprint, context)).toEqual({ sprintIds: ["s2", "s1"] });
    expect(copiedReferencePatch(task(), assignee, { ...context, resources: [] })).toBeNull();
    expect(copiedReferencePatch(task(), sprint, { ...context, sprints: [sprints[0]] })).toBeNull();
    expect(copiedReferencePatch(task(), sprint, { ...context, hasChildren: true })).toBeNull();
    expect(copiedReferencePatch(task({ milestone: true }), assignee, context)).toBeNull();
    expect(copiedReferencePatch(task(), { assigneeId: null }, context)).toEqual({ assigneeId: null });
    expect(copiedReferencePatch(task(), { sprintIds: [] }, context)).toEqual({ sprintIds: [] });
    expect(taskCellReference(task({ milestone: true }), "assignee")).toBeNull();
    expect(taskCellReference(task(), "name")).toBeNull();
  });
});

describe("WBSクリップボード変換（多言語）", () => {
  const tEn = createAppTranslator("en");
  const milestone = task({ milestone: true, milestoneMode: "fixed", fixedDate: "2026-10-01", duration: 0 });

  it("書き出すテキストは表示中の言語（context.t）に合わせる", () => {
    expect(taskCellText(milestone, "assignee", { ...context, t: tEn })).toBe("Fixed");
    expect(taskCellText({ ...milestone, milestoneMode: "flexible" }, "assignee", { ...context, t: tEn })).toBe("Flexible");
    expect(taskRowText(milestone, { ...context, t: tEn }).split("\t")[3]).toBe("Fixed");
    // 省略時は日本語
    expect(taskRowText(milestone, context).split("\t")[3]).toBe("固定");
  });

  it("貼り付けはどちらの言語の表記も受け付ける（大文字・小文字は区別しない）", () => {
    const flexible = { ...milestone, milestoneMode: "flexible" };
    ["固定", "Fixed", "fixed", "FIXED"].forEach(text => {
      expect(taskCellPatch(flexible, "assignee", text, context).patch, text).toEqual({ milestoneMode: "fixed" });
    });
    ["柔軟", "Flexible", "flexible", ""].forEach(text => {
      expect(taskCellPatch(milestone, "assignee", text, context).patch, text).toEqual({ milestoneMode: "flexible" });
    });
    ["完了", "済", "Done", "done", "true", "yes"].forEach(text => {
      expect(taskCellPatch(milestone, "progress", text, context).patch, text).toEqual({ progress: 100 });
    });
    ["未完了", "Not done", "not done", "false", "no", ""].forEach(text => {
      expect(taskCellPatch(milestone, "progress", text, context).patch, text).toEqual({ progress: 0 });
    });
    expect(taskCellPatch(milestone, "assignee", "Fix", context).ok).toBe(false);
  });

  it("英語で書き出した行を日本語表示の行へ貼り付けられる（逆も同様）", () => {
    const flexible = { ...milestone, milestoneMode: "flexible" };
    expect(taskRowPatch(flexible, taskRowText(milestone, { ...context, t: tEn }), context).patch.milestoneMode).toBe("fixed");
    expect(taskRowPatch(flexible, taskRowText(milestone, context), { ...context, t: tEn }).patch.milestoneMode).toBe("fixed");
  });
});

describe("atomic dependency paste", () => {
  it("自分自身を含む先行関係を一部だけ適用せず、TSVでも行を保護する", () => {
    const target = task({ id: "p2" });
    for (const text of ["2FS", "1FS, 2SS+1", "2FS, 1FS", "2FS, 99FS"]) {
      expect(taskCellPatch(target, "predecessors", text, context))
        .toEqual({ ok: false, patch: {}, error: "self-reference" });
      expect(taskRowPatch(target, "変更\t2027-04-01\t3\tr2\ts1\t80\t" + text, context))
        .toEqual({ patch: {}, errors: ["predecessors"], error: "self-reference" });
    }
    expect(taskCellPatch(target, "predecessors", "", context).patch).toEqual({ predecessors: [] });
    expect(taskCellPatch(target, "predecessors", "1SS-1", context).patch)
      .toEqual({ predecessors: [{ id: "p1", type: "SS", lag: -1 }] });
  });

  it("rejects mixed valid/unknown or malformed tokens without a partial patch", () => {
    for (const text of ["1FS, 99FS", "1FS, abc", "1FS,"]) {
      expect(taskCellPatch(task(), "predecessors", text, context)).toEqual({ ok: false, patch: {} });
    }
  });
});

describe("protected recurrence paste", () => {
  const recurring = () => task({ recurrence: { frequency: "daily", interval: 1, endDate: "2026-09-01" } });

  it.each(["2026-08-27", "2026-08-26", "", "—", "not-a-date"])("rejects a protected start cell (%j) with a distinct error", text => {
    expect(taskCellPatch(recurring(), "startDate", text, context)).toEqual({ ok: false, patch: {}, error: "protected-recurrence" });
  });

  it.each(["2026-08-27", "2026-08-26", "", "not-a-date"])("rejects the entire TSV row when its start cell is protected (%j)", startDate => {
    const target = recurring();
    const before = structuredClone(target);
    const result = taskRowPatch(target, `Changed\t${startDate}\t8\t鈴木\tSprint 2\t100\t2FS`, context);
    expect(result).toEqual({ patch: {}, errors: ["startDate", "progress"], error: "protected-recurrence" });
    expect(target).toEqual(before);
  });

  it("still accepts a name-only row and ordinary editable cells on a recurring task", () => {
    expect(taskRowPatch(recurring(), "Changed", context)).toEqual({ patch: { name: "Changed" }, errors: [] });
    expect(taskCellPatch(recurring(), "duration", "8", context)).toEqual({ ok: true, patch: { duration: 8 } });
  });

  it.each(["0", "50", "100", "", "—"])("protects derived series progress from paste (%j)", progress => {
    expect(taskCellPatch(recurring(), "progress", progress, context)).toEqual({ ok: false, patch: {}, error: "protected-recurrence" });
    expect(copiedTaskRowPatch(task({ progress: 100 }), recurring(), false)).not.toHaveProperty("progress");
  });

  it("copies the finite series aggregate and shows no aggregate when all occurrences are skipped", () => {
    const target = recurring();
    expect(taskCellText(target, "progress", { ...context, schedule: new Map([[target.id, { progress: 67, recurrenceMetadata: { activeOccurrenceCount: 3 } }]]) })).toBe("67");
    expect(taskCellText(target, "progress", { ...context, schedule: new Map([[target.id, { progress: 0, recurrenceMetadata: { activeOccurrenceCount: 0 } }]]) })).toBe("—");
    expect(target.progress).toBe(25);
  });

  it("preserves ordinary row partial-paste behavior for a malformed date", () => {
    expect(taskRowPatch(task(), "Changed\tnot-a-date\t8\t鈴木", context)).toEqual({
      patch: { name: "Changed", duration: 8, assigneeId: "r2" }, errors: ["startDate"],
    });
  });
});
