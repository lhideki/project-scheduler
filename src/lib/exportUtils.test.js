import { describe, it, expect } from "vitest";
import {
  PROJECT_JSON_SCHEMA,
  PROJECT_SCHEMA_VERSION,
  buildProjectExport,
  normalizeImportedProject,
  normalizeProjectVersions,
  escapeMermaidText,
  toMermaidId,
  generateMermaidGantt,
} from "./exportUtils.js";

describe("PROJECT_JSON_SCHEMA", () => {
  it("現行エクスポートの必須トップレベル項目を定義している", () => {
    expect(PROJECT_JSON_SCHEMA.required).toEqual([
      "schemaVersion",
      "exportedAt",
      "tasks",
      "resources",
      "sprints",
      "versions",
    ]);
    expect(PROJECT_JSON_SCHEMA.$defs.task.required).toEqual(["id", "name", "parentId", "order"]);
    expect(PROJECT_JSON_SCHEMA.$defs.resource.required).toEqual(["id", "name", "weeklyCapacity", "monthlyCapacity"]);
    expect(PROJECT_JSON_SCHEMA.$defs.sprint.required).toEqual(["id", "name", "startDate", "endDate", "order"]);
  });

  it("calendarException を $defs に定義し、type の enum を持つ（required には含めない）", () => {
    expect(PROJECT_JSON_SCHEMA.$defs.calendarException.required).toEqual(["date", "type"]);
    expect(PROJECT_JSON_SCHEMA.$defs.calendarException.properties.type.enum).toEqual(["holiday", "workday"]);
    expect(PROJECT_JSON_SCHEMA.required).not.toContain("calendarExceptions");
  });

  it("新しいバージョンの平準化条件は boolean、旧形式の互換性のため任意項目にする", () => {
    expect(PROJECT_JSON_SCHEMA.$defs.version.properties.rawLevelingOn.type).toBe("boolean");
    expect(PROJECT_JSON_SCHEMA.$defs.version.required).not.toContain("rawLevelingOn");
    expect(PROJECT_JSON_SCHEMA.$defs.version.properties.rawLevelingOn).not.toHaveProperty("default");
  });
});

describe("buildProjectExport", () => {
  it("現行スキーマの形でエクスポートデータを組み立てる", () => {
    const tasks = [{ id: "t1", name: "Task", parentId: null, order: 0, sprintIds: ["sp1"] }];
    const resources = [{ id: "r1", name: "担当者", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const sprints = [{ id: "sp1", name: "Sprint 1", startDate: "2024-01-01", endDate: "2024-01-12", order: 0 }];
    const versions = [{ id: "v1", name: "v1", createdAt: 1, tasks: [], hasWbsInfo: true, rawTasks: [], rawResources: [], rawSprints: [], hasFullSnapshot: true }];
    const out = buildProjectExport(tasks, resources, sprints, versions, true);

    expect(out.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(out.exportedAt).toMatch(/T/);
    expect(out.tasks).toEqual(tasks);
    expect(out.resources).toEqual(resources);
    expect(out.sprints).toEqual(sprints);
    expect(out.versions).toEqual(versions);
    expect(out.levelingOn).toBe(true);

    tasks[0].name = "changed";
    expect(out.tasks[0].name).toBe("Task");
  });

  it("levelingOn を省略すると false になる", () => {
    const out = buildProjectExport([], [], [], []);
    expect(out.levelingOn).toBe(false);
  });

  it("calendarExceptions を第6引数で受け取り、ディープコピーして返す", () => {
    const exceptions = [{ date: "2026-05-01", type: "holiday", name: "創立記念日" }];
    const out = buildProjectExport([], [], [], [], false, exceptions);
    expect(out.calendarExceptions).toEqual(exceptions);
    exceptions[0].name = "changed";
    expect(out.calendarExceptions[0].name).toBe("創立記念日");
  });

  it("calendarExceptions を省略すると空配列になる", () => {
    expect(buildProjectExport([], [], [], []).calendarExceptions).toEqual([]);
  });
});

describe("normalizeProjectVersions", () => {
  it("full snapshot の有無から hasFullSnapshot を再計算する", () => {
    const out = normalizeProjectVersions([{
      id: "v1",
      name: "full",
      createdAt: 1,
      tasks: [],
      hasWbsInfo: true,
      rawTasks: [{ id: "t1", name: "Task", parentId: null, order: 0, sprintIds: ["sp1"] }],
      rawResources: [],
      rawSprints: [],
    }]);
    expect(out[0].hasFullSnapshot).toBe(true);
    expect(out[0].rawTasks).toEqual([{ id: "t1", name: "Task", parentId: null, order: 0, sprintIds: ["sp1"] }]);
  });

  it("オブジェクトでない version 要素は拒否する", () => {
    expect(() => normalizeProjectVersions([null])).toThrow("invalid_project_json");
  });
});

describe("normalizeImportedProject", () => {
  it("現行形式のJSONをそのまま受け付ける", () => {
    const out = normalizeImportedProject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      exportedAt: "2026-08-26T00:00:00.000Z",
      tasks: [{ id: "t1", name: "Task", parentId: null, order: 0, sprintIds: ["sp1"] }],
      resources: [{ id: "r1", name: "担当者", weeklyCapacity: 5, monthlyCapacity: 20 }],
      sprints: [],
      versions: [],
      levelingOn: true,
    });

    expect(out.tasks).toEqual([{ id: "t1", name: "Task", parentId: null, order: 0, sprintIds: ["sp1"] }]);
    expect(out.sprints).toEqual([]);
    expect(out.versions).toEqual([]);
    expect(out.schemaVersion).toBe(PROJECT_SCHEMA_VERSION);
    expect(out.exportedAt).toBe("2026-08-26T00:00:00.000Z");
    expect(out.levelingOn).toBe(true);
  });

  it("levelingOn が無い旧形式のJSONは false にフォールバックする", () => {
    const out = normalizeImportedProject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      exportedAt: "2026-08-26T00:00:00.000Z",
      tasks: [],
      resources: [],
      sprints: [],
      versions: [],
    });
    expect(out.levelingOn).toBe(false);
  });

  it("calendarExceptions を保持し、無い旧形式は空配列にフォールバックする", () => {
    const withEx = normalizeImportedProject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      exportedAt: "2026-08-26T00:00:00.000Z",
      tasks: [], resources: [], sprints: [], versions: [],
      calendarExceptions: [{ date: "2026-05-01", type: "holiday", name: "創立記念日" }],
    });
    expect(withEx.calendarExceptions).toEqual([{ date: "2026-05-01", type: "holiday", name: "創立記念日" }]);

    const withoutEx = normalizeImportedProject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      exportedAt: "2026-08-26T00:00:00.000Z",
      tasks: [], resources: [], sprints: [], versions: [],
    });
    expect(withoutEx.calendarExceptions).toEqual([]);
  });

  it("calendarExceptions キーが存在するのに配列でない場合は拒否する（黙って [] に丸めない）", () => {
    expect(() => normalizeImportedProject({
      schemaVersion: PROJECT_SCHEMA_VERSION,
      exportedAt: "2026-08-26T00:00:00.000Z",
      tasks: [], resources: [], sprints: [], versions: [],
      calendarExceptions: {},
    })).toThrow("invalid_project_json");
  });

  it("旧形式や必須項目不足のJSONは拒否する", () => {
    expect(() => normalizeImportedProject({ tasks: [] })).toThrow("invalid_project_json");
    expect(() => normalizeImportedProject({
      tasks: [{ id: "t1", name: "Task", parentId: null, order: 0, sprintId: "sp1" }],
      resources: [{ id: "r1", name: "担当者", weeklyCapacity: 5, monthlyCapacity: 20 }],
    })).toThrow("invalid_project_json");
    expect(() => normalizeImportedProject(null)).toThrow("invalid_project_json");
  });
});

describe("escapeMermaidText", () => {
  it("コロン・カンマ・改行をスペースに置換する", () => {
    expect(escapeMermaidText("設計:詳細,実装\n完了")).toBe("設計 詳細 実装 完了");
  });
  it("連続空白は1つにまとめ、前後をtrimする", () => {
    expect(escapeMermaidText("  a   b  ")).toBe("a b");
  });
  it("空文字/未指定は（無題）にフォールバックする", () => {
    expect(escapeMermaidText("")).toBe("（無題）");
    expect(escapeMermaidText(undefined)).toBe("（無題）");
  });
});

describe("toMermaidId", () => {
  it("英数字・アンダースコア以外を_に置換する", () => {
    expect(toMermaidId("1.2/設計")).toBe("t1_2___");
  });
  it("先頭が英字でなければtを前置する", () => {
    expect(toMermaidId("1.2")).toBe("t1_2");
    expect(toMermaidId("abc")).toBe("abc");
  });
});

describe("generateMermaidGantt", () => {
  it("1日のタスクと月をまたぐ作業の最終日を含め、マイルストーンは0日のままにする", () => {
    const tasks = ["One", "Across", "Gate"].map((name, order) => ({
      id: name, name, parentId: null, order, milestone: name === "Gate",
    }));
    const schedule = new Map([
      ["One", { schedStart: "2027-03-31", schedFinish: "2027-03-31" }],
      ["Across", { schedStart: "2027-03-31", schedFinish: "2027-04-01" }],
      ["Gate", { schedStart: "2027-04-01", schedFinish: "2027-04-01" }],
    ]);
    const lines = generateMermaidGantt(tasks, schedule).split("\n").map(line => line.trim());
    expect(lines.filter(line => line === "inclusiveEndDates")).toHaveLength(1);
    expect(lines.indexOf("inclusiveEndDates")).toBeLessThan(lines.indexOf("One :t1, 2027-03-31, 2027-03-31"));
    expect(lines).toContain("Across :t2, 2027-03-31, 2027-04-01");
    expect(lines).toContain("Gate :milestone, t3, 2027-04-01, 0d");
  });

  it("グループはsection、リーフはタスク行として出力する", () => {
    const tasks = [
      { id: "g1", name: "要件定義", parentId: null, order: 0 },
      { id: "t1", name: "ヒアリング", parentId: "g1", order: 0, progress: 50 },
    ];
    const schedule = new Map([
      ["t1", { schedStart: "2024-01-09", schedFinish: "2024-01-11", critical: true }],
    ]);
    const out = generateMermaidGantt(tasks, schedule);
    expect(out).toContain("section 要件定義");
    expect(out).toContain("ヒアリング :crit, active, t1_1, 2024-01-09, 2024-01-11");
  });

  it.each([
    ["Title change", "#84;itle change"], ["section UI", "#115;ection UI"],
    ["Ganttチャート", "#71;anttチャート"], ["Click review", "#67;lick review"],
    ["2027-04-01 delivery", "#50;027-04-01 delivery"], ["5% gate", "#53;% gate"],
    ["%% review", "#37;% review"], ["Issue #68; review", "Issue #35;68; review"],
    ["Title case #68; review", "#84;itle case #35;68; review"],
    ["GanttChart", "GanttChart"], ["100% complete", "100% complete"], ["Issue #68", "Issue #68"],
  ])("タスク名 %s をディレクティブやコメント、文字参照として解釈させない", (name, label) => {
    const tasks = [{ id: "a", name, parentId: null, order: 0 }];
    const schedule = new Map([["a", { schedStart: "2027-04-01", schedFinish: "2027-04-02" }]]);
    expect(generateMermaidGantt(tasks, schedule).split("\n").at(-1))
      .toBe(`    ${label} :t1, 2027-04-01, 2027-04-02`);
  });

  it("スケジュール未確定（schedStart/schedFinish無し）のタスクは出力から除外する", () => {
    const tasks = [{ id: "t1", name: "未確定", parentId: null, order: 0 }];
    const schedule = new Map();
    const out = generateMermaidGantt(tasks, schedule);
    expect(out).not.toContain("未確定");
  });

  it("マイルストーンは終了フィールドを0dにする", () => {
    const tasks = [{ id: "m1", name: "完了", parentId: null, order: 0, milestone: true }];
    const schedule = new Map([["m1", { schedStart: "2024-01-09", schedFinish: "2024-01-09", critical: false, progress: 0 }]]);
    const out = generateMermaidGantt(tasks, schedule);
    expect(out).toContain("完了 :milestone, t1, 2024-01-09, 0d");
  });

  it("兄弟タスクにはそれぞれ異なるMermaid IDを振る", () => {
    const tasks = [
      { id: "t1", name: "A", parentId: null, order: 0 },
      { id: "t2", name: "B", parentId: null, order: 1 },
    ];
    const schedule = new Map([
      ["t1", { schedStart: "2024-01-09", schedFinish: "2024-01-10", critical: false, progress: 0 }],
      ["t2", { schedStart: "2024-01-09", schedFinish: "2024-01-10", critical: false, progress: 0 }],
    ]);
    const out = generateMermaidGantt(tasks, schedule);
    expect(out).toContain("A :t1, 2024-01-09, 2024-01-10");
    expect(out).toContain("B :t2, 2024-01-09, 2024-01-10");
  });
});

it("exports individual recurring dates to Mermaid without excluding fixed weekends", () => {
  const tasks = [{ id: "r", name: "Review", parentId: null, order: 0, recurrence: { frequency: "weekly", interval: 1 } }];
  const schedule = new Map([["r", { schedStart: "2026-10-11", schedFinish: "2026-10-18", occurrences: [
    { occurrenceDate: "2026-10-11", schedStart: "2026-10-11", schedFinish: "2026-10-11" },
    { occurrenceDate: "2026-10-18", schedStart: "2026-10-20", schedFinish: "2026-10-21" },
  ] }]]);
  const output = generateMermaidGantt(tasks, schedule);
  expect(output).toContain("    inclusiveEndDates\n");
  expect(output).toContain("Review [2026-10-11]");
  expect(output).toContain("Review [2026-10-18]");
  expect(output).toContain("2026-10-20, 2026-10-21");
  expect(output).not.toContain("excludes weekends");
});


describe("per-occurrence progress export", () => {
  it("keeps schema-v1 progress and skip fields optional, bounded and extension-friendly", () => {
    const override = PROJECT_JSON_SCHEMA.$defs.occurrenceOverride;
    expect(PROJECT_SCHEMA_VERSION).toBe(1);
    expect(override.properties.progress).toMatchObject({ type: "number", minimum: 0, maximum: 100 });
    expect(override.properties.skipped.type).toBe("boolean");
    expect(override.required || []).not.toContain("progress");
    expect(override.required || []).not.toContain("skipped");
    expect(override.additionalProperties).toBe(true);
    const snapshot = PROJECT_JSON_SCHEMA.$defs.occurrenceSnapshot;
    expect(snapshot.properties.progress).toMatchObject({ type: "number", minimum: 0, maximum: 100 });
    expect(snapshot.properties.skipped.type).toBe("boolean");
    expect(snapshot.required).not.toContain("progress");
    expect(snapshot.required).not.toContain("skipped");
  });

  it("round-trips explicit zero, false, skipped progress and dormant extension fields without rewriting the baseline", () => {
    const tasks = [{ id: "r", name: "Review", parentId: null, order: 0, startDate: "2026-10-11", duration: 1, progress: 40,
      recurrence: { frequency: "daily", interval: 1, endDate: "2026-10-13" },
      occurrenceOverrides: {
        "2026-10-11": { progress: 0, skipped: false },
        "2026-10-12": { progress: 75, skipped: true, extension: { keep: ["value"] } },
        "2025-10-11": { progress: 100, skipped: true },
      }, extension: { keep: true },
    }];
    const exported = buildProjectExport(tasks, [], [], []);
    const imported = normalizeImportedProject(JSON.parse(JSON.stringify(exported)));
    expect(imported.tasks).toEqual(tasks);
    expect(imported.tasks[0].progress).toBe(40);
    expect(imported.tasks[0].occurrenceOverrides).not.toBe(tasks[0].occurrenceOverrides);
    expect(buildProjectExport(imported.tasks, [], [], []).tasks).toEqual(tasks);
  });

  it.each(["Skipped", "スキップ"])("uses each occurrence's effective progress and an explicit %s label", skippedLabel => {
    const tasks = [{ id: "r", name: "Review", parentId: null, order: 0, progress: 90, recurrence: {} }];
    const occurrences = [0, 45, 100, 100].map((progress, i) => ({
      occurrenceDate: `2026-10-${11 + i}`, schedStart: `2026-10-${11 + i}`, schedFinish: `2026-10-${11 + i}`,
      progress, skipped: i === 3,
    }));
    const before = structuredClone(occurrences);
    const schedule = new Map([["r", { schedStart: "2026-10-11", schedFinish: "2026-10-14", occurrences }]]);
    const lines = generateMermaidGantt(tasks, schedule, { skippedLabel }).split("\n");
    expect(lines.find(line => line.includes("[2026-10-11]"))).not.toMatch(/:(?:active|done)/);
    expect(lines.find(line => line.includes("[2026-10-12]"))).toContain(":active,");
    expect(lines.find(line => line.includes("[2026-10-13]"))).toContain(":done,");
    const skipped = lines.find(line => line.includes("[2026-10-14]"));
    expect(skipped).toContain(`[${skippedLabel}]`);
    expect(skipped).not.toMatch(/:(?:active|done)/);
    expect(occurrences).toEqual(before);
  });
});
