import { describe, it, expect } from "vitest";
import { buildHolidayMap, makeCalendar } from "./calendar.js";
import {
  runCPM, rollupSummaries, levelResources, dailyLoads, topoOrder, earliestSprintFloor,
  deriveProjectStart, autoScheduleStartDates, computeAutoSchedule, buildDisplaySchedule,
} from "./scheduling.js";
import { weekKey, monthKey } from "./calendar.js";
import { createAppTranslator, formatLevelWarning } from "./i18n.js";
import { detectSprintConflicts } from "./sprints.js";

// 2024-01-09(火)〜2024-02-09の間は土日以外の非稼働日が無い期間なので、
// 日付計算の期待値を単純な曜日カウントで検証できる。
const cal = makeCalendar(buildHolidayMap(2024, 2024));

describe("runCPM", () => {
  it("FS依存で後続タスクのESが先行タスクの終了翌稼働日になり、フロート0はcriticalになる", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 3, predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, duration: 2, predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    ];
    const { result, projectEnd } = runCPM(tasks, cal, "2024-01-09", []);
    expect(result.get("A").schedStart).toBe("2024-01-09");
    expect(result.get("A").schedFinish).toBe("2024-01-11"); // 火水木の3稼働日
    expect(result.get("B").schedStart).toBe("2024-01-12"); // 木の翌稼働日=金
    expect(result.get("B").schedFinish).toBe("2024-01-15"); // 金+月の2稼働日
    expect(result.get("A").critical).toBe(true);
    expect(result.get("B").critical).toBe(true);
    expect(projectEnd).toBe("2024-01-15");
  });

  it("respectManualPins=true（既定）では開始日入力済みタスクは依存関係より手入力日を優先する", () => {
    const tasks = [
      { id: "X", name: "X", parentId: null, order: 0, startDate: "2024-01-09", duration: 2, predecessors: [] },
      // 依存関係上は 2024-01-11 が最短だが、手入力の 2024-01-10 をそのまま使う
      { id: "Y", name: "Y", parentId: null, order: 1, startDate: "2024-01-10", duration: 2, predecessors: [{ id: "X", type: "FS", lag: 0 }] },
    ];
    const { result } = runCPM(tasks, cal, "2024-01-09", [], { respectManualPins: true });
    expect(result.get("Y").schedStart).toBe("2024-01-10");
  });

  it("respectManualPins=false（自動スケジューリング実行）では手入力日を無視し依存関係で再計算する", () => {
    const tasks = [
      { id: "X", name: "X", parentId: null, order: 0, startDate: "2024-01-09", duration: 2, predecessors: [] },
      { id: "Y", name: "Y", parentId: null, order: 1, startDate: "2024-01-10", duration: 2, predecessors: [{ id: "X", type: "FS", lag: 0 }] },
    ];
    const { result } = runCPM(tasks, cal, "2024-01-09", [], { respectManualPins: false });
    expect(result.get("Y").schedStart).toBe("2024-01-11");
  });

  it("進捗率が入力済みのタスクはrespectManualPins=falseでも開始日を固定する", () => {
    const tasks = [
      { id: "X", name: "X", parentId: null, order: 0, startDate: "2024-01-09", duration: 2, predecessors: [] },
      {
        id: "Y", name: "Y", parentId: null, order: 1, startDate: "2024-01-10", duration: 2, progress: 50,
        predecessors: [{ id: "X", type: "FS", lag: 0 }],
      },
    ];
    const { result } = runCPM(tasks, cal, "2024-01-09", [], { respectManualPins: false });
    expect(result.get("Y").schedStart).toBe("2024-01-10");
  });

  it.each([false, true])("着手済みの開始日は後のスプリントに移さず、後続もその日程から計算する（平準化 %s）", leveling => {
    const sprints = [{ id: "s", startDate: "2027-04-12", endDate: "2027-04-16" }];
    const resources = [{ id: "team", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const base = { parentId: null, startDate: "2027-04-01", duration: 1, sprintIds: ["s"], predecessors: [] };
    const tasks = [
      { ...base, id: "started", order: 0, progress: 35, duration: 2, assigneeId: "team" },
      { ...base, id: "done", order: 1, progress: 100 },
      { ...base, id: "future", order: 2, progress: 0 },
      { ...base, id: "undated", order: 3, progress: 50, startDate: "" },
      { id: "next", order: 4, duration: 1, predecessors: [{ id: "started", type: "FS", lag: 0 }] },
    ];
    const expected = { started: "2027-04-01", done: "2027-04-01", future: "2027-04-12", undated: "2027-04-12", next: "2027-04-05" };
    for (const respectManualPins of [true, false]) {
      const { result } = runCPM(tasks, cal, base.startDate, sprints, { respectManualPins });
      const { schedule } = buildDisplaySchedule(tasks, result, resources, cal, sprints, { leveling });
      for (const [id, date] of Object.entries(expected)) {
        expect(result.get(id).ES, id).toBe(date);
        expect(schedule.get(id).schedStart, id).toBe(date);
      }
      expect(schedule.get("started").schedFinish).toBe("2027-04-02");
    }
    const auto = computeAutoSchedule(tasks, cal, base.startDate, sprints, resources, { leveling });
    expect(auto.converged).toBe(true);
    expect(Object.fromEntries(auto.startDates)).toEqual(expected);
  });

  it.each([false, true])("着手後に休日になった開始日を動かさず、工数は稼働日に割り当てる（平準化 %s）", leveling => {
    const dayOff = "2024-01-12"; // 金曜日
    const calendar = makeCalendar(new Map(), [{ date: dayOff, type: "holiday" }]);
    const tasks = [
      { id: "A", startDate: dayOff, duration: 1.5, progress: 35, assigneeId: "r" },
      { id: "B", duration: 1, predecessors: [{ id: "A", type: "SS", lag: 1 }] },
      { id: "C", duration: 1, predecessors: [{ id: "A", type: "FS", lag: 0 }] },
      { id: "done", startDate: "2024-01-13", duration: 1, progress: 100 },
      { id: "todo", startDate: dayOff, duration: 1, progress: 0 },
      { id: "undated", duration: 1, progress: 20 },
    ];
    const resources = [{ id: "r", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result } = runCPM(tasks, calendar, dayOff, []);
    const { schedule } = buildDisplaySchedule(tasks, result, resources, calendar, [], { leveling });
    expect(result.get("A").ES).toBe(dayOff);
    expect(schedule.get("A")).toMatchObject({
      schedStart: dayOff, schedFinish: "2024-01-16",
      allocation: { alloc: [{ date: "2024-01-15", load: 1 }, { date: "2024-01-16", load: 0.5 }] },
    });
    expect(schedule.get("done").schedStart).toBe("2024-01-13");
    const { startDates, converged } = computeAutoSchedule(tasks, calendar, dayOff, [], resources, { leveling });
    expect(converged).toBe(true);
    expect(Object.fromEntries(startDates)).toEqual({
      A: dayOff, B: "2024-01-15", C: "2024-01-17", done: "2024-01-13", todo: "2024-01-15", undated: "2024-01-15",
    });
  });

  it("固定マイルストーン自身はLS/LFで表示し、その手前のタスクはES/EFのまま変化しない", () => {
    const tasks = [
      { id: "C", name: "C", parentId: null, order: 0, duration: 5, predecessors: [] },
      {
        id: "M", name: "M", parentId: null, order: 1, duration: 0, milestone: true, milestoneMode: "fixed",
        fixedDate: "2024-01-31", predecessors: [{ id: "C", type: "FS", lag: 0 }],
      },
    ];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    const c = result.get("C");
    const m = result.get("M");
    // Cの表示スケジュールはES/EFのまま（固定マイルストーンに引っ張られて後ろ倒しにならない）
    expect(c.schedStart).toBe(c.ES);
    expect(c.schedFinish).toBe(c.EF);
    expect(c.ES).toBe("2024-01-09");
    // Cはフロートを持つ（固定マイルストーンまで余裕がある）ため非クリティカル
    expect(c.float).toBeGreaterThan(0);
    expect(c.critical).toBe(false);
    // Mはgoverned=true、表示は固定期日ベースのLS/LF
    expect(m.governed).toBe(true);
    expect(m.schedStart).toBe("2024-01-31");
    expect(m.schedFinish).toBe("2024-01-31");
  });

  it("スプリントの開始日は依存関係より前倒しの計算結果を後ろ倒しにする下限としてのみ働く", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 1, predecessors: [], sprintIds: ["sp1"] },
    ];
    const sprints = [{ id: "sp1", name: "S1", startDate: "2024-01-16", endDate: "2024-01-31", order: 0 }];
    const { result } = runCPM(tasks, cal, "2024-01-09", sprints, { respectManualPins: false });
    // 依存が無く本来は2024-01-09開始だが、スプリント開始日2024-01-16まで後ろ倒しされる
    expect(result.get("A").schedStart).toBe("2024-01-16");
  });
});

describe("rollupSummaries", () => {
  it.each([
    [[0.4], 0.4], [[99.6], 99.6], [[99, 100], 99.5], [[0, 0.4], 0.2],
    [[0.1, 0.2], 0.15], [[0, 0, 1], 0.33], [[99.999, 100], 99.9995],
    [[0.29, 0], 0.15], [[0.27, 0.02], 0.15], [[99.9, 99.99], 99.95],
    [[100, 50, 0, 0], 38], [[100, 100, 0], 67], [[0, 0], 0], [[100, 100], 100],
  ])("keeps the status of progress values %j through nested groups", (values, expected) => {
    const tasks = [{ id: "root" }, { id: "group", parentId: "root" }];
    const result = new Map();
    values.forEach((progress, i) => {
      const id = "v" + i;
      tasks.push({ id, parentId: "group" });
      result.set(id, { progress, schedStart: "2024-01-09", schedFinish: "2024-01-09" });
    });
    rollupSummaries(tasks, result);
    for (const id of ["root", "group"]) expect(result.get(id).progress).toBe(expected);
  });

  it("does not promote a partial group even when its mean hits a floating-point boundary", () => {
    const tasks = [{ id: "g" }, { id: "a", parentId: "g" }, { id: "b", parentId: "g" }];
    for (const [a, b] of [[0, Number.MIN_VALUE], [99.99999999999999, 100]]) {
      const result = new Map([["a", { progress: a }], ["b", { progress: b }]]);
      const { progress } = rollupSummaries(tasks, result).get("g");
      expect(progress).toBeGreaterThan(0);
      expect(progress).toBeLessThan(100);
    }
  });

  it("グループの表示期間・critical・進捗を子タスクから積み上げる", () => {
    const tasks = [
      { id: "g", name: "G", parentId: null, order: 0 },
      { id: "c1", name: "C1", parentId: "g", order: 0 },
      { id: "c2", name: "C2", parentId: "g", order: 1 },
    ];
    const result = new Map([
      ["c1", { schedStart: "2024-01-10", schedFinish: "2024-01-12", critical: false, progress: 40 }],
      ["c2", { schedStart: "2024-01-08", schedFinish: "2024-01-20", critical: true, progress: 60 }],
    ]);
    rollupSummaries(tasks, result);
    const g = result.get("g");
    expect(g.schedStart).toBe("2024-01-08");
    expect(g.schedFinish).toBe("2024-01-20");
    expect(g.critical).toBe(true);
    expect(g.progress).toBe(50);
    expect(g.isSummary).toBe(true);
  });
});

describe("levelResources", () => {
  it("優先度は毎回並べ替えず、先行の完了後は高優先の後続をすぐ配置する", () => {
    const tasks = [
      { id: "last", order: 3, predecessors: [] },
      { id: "gate", order: 1, predecessors: [] },
      { id: "predecessor", order: 0, parentId: "gate", predecessors: [] },
      { id: "urgent", order: 2, predecessors: [{ id: "gate", type: "FS", lag: 0 }] },
    ].map(t => ({ name: t.id, parentId: null, startDate: "2024-01-09", duration: 1, assigneeId: "r", ...t }));
    const cpm = new Map(tasks.map(t => [t.id, { float: t.id === "urgent" ? -2 : 1 }]));
    const { placed } = levelResources(tasks, cpm, [{ id: "r", name: "R" }], cal, []);
    expect(Object.keys(placed)).toEqual(["predecessor", "urgent", "last"]);
    expect(placed.urgent.start).toBe("2024-01-10");
    expect(placed.last.start).toBe("2024-01-11");
  });

  it("循環時も配置可能なタスクを優先し、候補が尽きたら最も優先度の高い残りから処理する", () => {
    const tasks = [
      { id: "a", order: 1, predecessors: [{ id: "b", type: "FS", lag: 0 }] },
      { id: "b", order: 0, predecessors: [{ id: "a", type: "FS", lag: 0 }] },
      { id: "free", order: 2, predecessors: [] },
    ].map(t => ({ name: t.id, parentId: null, startDate: "2024-01-09", duration: 1, ...t }));
    const cpm = new Map(tasks.map(t => [t.id, { float: t.id === "free" ? 5 : 0 }]));
    const { placed } = levelResources(tasks, cpm, [], cal, []);
    expect(Object.keys(placed)).toEqual(["free", "b", "a"]);
    expect(placed.a.start).toBe("2024-01-10");
  });

  it("多数の独立した行で全候補のフロートを配置ごとに読み直さない", () => {
    const tasks = Array.from({ length: 512 }, (_, i) => ({
      id: "t" + i, name: "Work", parentId: null, order: i,
      startDate: "2024-01-09", duration: 1, predecessors: [],
    }));
    let reads = 0;
    const cpm = new Map(tasks.map((t, i) => [t.id, { get float() { reads++; return i % 17; } }]));
    const { placed } = levelResources(tasks, cpm, [], cal, []);
    expect(Object.keys(placed)).toHaveLength(tasks.length);
    expect(Object.keys(placed).slice(0, 3)).toEqual(["t0", "t17", "t34"]);
    // 同じ処理でも実行環境によって所要時間は違うため、順位の参照回数で退行を検出する。
    expect(reads).toBeLessThan(tasks.length * 64);
  });

  it.each([
    ["週次", 1, 20],
    ["月次", 5, 1],
  ])("%s上限で探索上限内に割り当てきれない場合は探索開始日からの連続配置に戻して警告する", (label, weeklyCapacity, monthlyCapacity) => {
    const tasks = [
      { id: "T", name: "大きなタスク", parentId: null, order: 0, startDate: "2024-01-09", duration: 500, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "担当者1", weeklyCapacity, monthlyCapacity }];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed, warnings, allocations } = levelResources(tasks, result, resources, cal, []);
    expect(placed.T).toEqual({ start: "2024-01-09", finish: cal.endFromStart("2024-01-09", 500) });
    expect(allocations.T.overCapacity).toBe(true);
    expect(allocations.T.alloc).toEqual(dailyLoads(cal, "2024-01-09", 500));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toEqual({
      code: "capacity-exceeded",
      taskId: "T",
      params: {
        taskName: "大きなタスク", resourceName: "担当者1", duration: 500,
        dailyCapacity: 1, weeklyCapacity, monthlyCapacity, searchWorkdays: 2000, start: "2024-01-09",
      },
    });
    // 文言は lib では組み立てず、メッセージカタログから作る（日本語は従来どおり）
    const text = formatLevelWarning(createAppTranslator("ja"), warnings[0]);
    expect(text).toContain("「大きなタスク」（担当者: 担当者1、工数: 500人日）");
    expect(text).toContain(label);
    expect(text).toContain("（探索上限: 2,000稼働日）。開始日を2024/01/09とし");
    expect(text).toContain("稼働上限を超過");
  });

  it("割当不成立のタスクの負荷と終了日を、他タスクの平準化・依存関係に反映する", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 500, assigneeId: "r1", predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, startDate: "2024-01-09", duration: 1, assigneeId: "r1", predecessors: [] },
      { id: "C", name: "C", parentId: null, order: 2, duration: 1, predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 1, monthlyCapacity: 20 }];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed, warnings } = levelResources(tasks, result, resources, cal, []);
    const aFinish = cal.endFromStart("2024-01-09", 500);
    expect(placed.A.finish).toBe(aFinish);
    // A の連続配置（上限超過のまま登録）と同じ週には B を割り当てられない
    expect(placed.B.start > aFinish).toBe(true);
    expect(weekKey(placed.B.start) > weekKey(aFinish)).toBe(true);
    expect(placed.C.start).toBe(cal.shift(aFinish, 1));
    expect(warnings).toHaveLength(1);
  });

  it("割当不成立時も依存関係・手入力開始日・スプリントの下限を守る", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 5, predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, startDate: "2024-01-18", duration: 500, assigneeId: "r1", sprintIds: ["s"], predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 1, monthlyCapacity: 20 }];
    const sprints = [{ id: "s", startDate: "2024-01-22", endDate: "2024-02-09" }];
    const { result } = runCPM(tasks, cal, "2024-01-09", sprints);
    const { placed, warnings } = levelResources(tasks, result, resources, cal, sprints);
    expect(placed.B.start).toBe("2024-01-22");
    expect(warnings).toHaveLength(1);
  });

  it("週次上限に達した週の残りを非割当日として翌週へ延長する（Issue #30 の想定例）", () => {
    // 2024-01-15(月)開始・工数3人日・週次上限2人日: 月・火に2人日、翌月曜に1人日
    const tasks = [
      { id: "T", name: "T", parentId: null, order: 0, startDate: "2024-01-15", duration: 3, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 2, monthlyCapacity: 20 }];
    const { result } = runCPM(tasks, cal, "2024-01-15", []);
    const { placed, warnings, allocations } = levelResources(tasks, result, resources, cal, []);
    expect(placed.T).toEqual({ start: "2024-01-15", finish: "2024-01-22" });
    expect(allocations.T.alloc).toEqual([
      { date: "2024-01-15", load: 1 },
      { date: "2024-01-16", load: 1 },
      { date: "2024-01-22", load: 1 },
    ]);
    // 水〜金は週次上限による非割当。土日は非稼働日なので idle には含めない（カレンダーから求める）
    expect(allocations.T.idle).toEqual([
      { date: "2024-01-17", reason: "weekly" },
      { date: "2024-01-18", reason: "weekly" },
      { date: "2024-01-19", reason: "weekly" },
    ]);
    expect(warnings).toEqual([]);
  });

  it("従来は配置できなかった、どの連続期間でも週次上限を超えるタスクも週をまたいで割り当てる", () => {
    const tasks = [
      { id: "T", name: "T", parentId: null, order: 0, startDate: "2024-01-09", duration: 10, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 2, monthlyCapacity: 20 }];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed, warnings, allocations } = levelResources(tasks, result, resources, cal, []);
    expect(warnings).toEqual([]);
    expect(allocations.T.alloc.map(a => a.date)).toEqual([
      "2024-01-09", "2024-01-10", "2024-01-15", "2024-01-16", "2024-01-22",
      "2024-01-23", "2024-01-29", "2024-01-30", "2024-02-05", "2024-02-06",
    ]);
    expect(placed.T).toEqual({ start: "2024-01-09", finish: "2024-02-06" });
  });

  it("日別割当の合計は工数と一致し、同じ担当者の複数タスクの合計は日次・週次・月次上限を超えない", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 3.3, assigneeId: "r1", predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, startDate: "2024-01-10", duration: 4.75, assigneeId: "r1", predecessors: [] },
      { id: "C", name: "C", parentId: null, order: 2, duration: 2.5, assigneeId: "r1", predecessors: [{ id: "A", type: "SS", lag: 1 }] },
      { id: "D", name: "D", parentId: null, order: 3, startDate: "2024-01-09", duration: 6, assigneeId: "r1", progress: 10, predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 2.5, monthlyCapacity: 9 }];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    const { allocations, warnings } = levelResources(tasks, result, resources, cal, []);
    expect(warnings).toEqual([]);
    const day = {}, week = {}, month = {};
    tasks.forEach(t => {
      const sum = allocations[t.id].alloc.reduce((acc, a) => acc + a.load, 0);
      expect(sum).toBeCloseTo(t.duration, 9);
      allocations[t.id].alloc.forEach(({ date, load }) => {
        day[date] = (day[date] || 0) + load;
        week[weekKey(date)] = (week[weekKey(date)] || 0) + load;
        month[monthKey(date)] = (month[monthKey(date)] || 0) + load;
      });
    });
    Object.values(day).forEach(v => expect(v).toBeLessThanOrEqual(1 + 1e-9));
    Object.values(week).forEach(v => expect(v).toBeLessThanOrEqual(2.5 + 1e-9));
    Object.values(month).forEach(v => expect(v).toBeLessThanOrEqual(9 + 1e-9));
  });

  it("休日指定・稼働日指定を日別割当に反映する", () => {
    const calEx = makeCalendar(buildHolidayMap(2024, 2024), [
      { date: "2024-01-16", type: "holiday", name: "創立記念日" },
      { date: "2024-01-20", type: "workday", name: "休日出勤" },
    ]);
    const tasks = [
      { id: "T", name: "T", parentId: null, order: 0, startDate: "2024-01-15", duration: 6, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 0, monthlyCapacity: 0 }];
    const { result } = runCPM(tasks, calEx, "2024-01-15", []);
    const { allocations } = levelResources(tasks, result, resources, calEx, []);
    // 1/16（休日指定）は飛ばし、1/20（土曜の稼働日指定）には割り当てる
    expect(allocations.T.alloc.map(a => a.date)).toEqual([
      "2024-01-15", "2024-01-17", "2024-01-18", "2024-01-19", "2024-01-20", "2024-01-22",
    ]);
    expect(allocations.T.idle).toEqual([]);
  });

  it("他タスクで埋まっている日は日次上限による非割当として、そのタスクを記録する", () => {
    const tasks = [
      { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-17", duration: 2, assigneeId: "r1", predecessors: [] },
      { id: "T2", name: "T2", parentId: null, order: 1, startDate: "2024-01-15", duration: 4, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result } = runCPM(tasks, cal, "2024-01-15", []);
    const { placed, allocations } = levelResources(tasks, result, resources, cal, []);
    expect(placed.T1).toEqual({ start: "2024-01-17", finish: "2024-01-18" });
    expect(placed.T2).toEqual({ start: "2024-01-15", finish: "2024-01-22" });
    expect(allocations.T2.alloc.map(a => a.date)).toEqual(["2024-01-15", "2024-01-16", "2024-01-19", "2024-01-22"]);
    expect(allocations.T2.idle).toEqual([
      { date: "2024-01-17", reason: "daily", taskIds: ["T1"] },
      { date: "2024-01-18", reason: "daily", taskIds: ["T1"] },
    ]);
  });

  it("着手済みタスクは開始日を固定したまま稼働上限内に割り当て、同じ日に二重に割り当てない", () => {
    // 同じフロートなら WBS 順で X が先に確定する。着手済みの Y は開始日 1/15 のまま、空いている日に割り当てる。
    const tasks = [
      { id: "X", name: "X", parentId: null, order: 0, startDate: "2024-01-15", duration: 2, assigneeId: "r1", predecessors: [] },
      { id: "Y", name: "Y", parentId: null, order: 1, startDate: "2024-01-15", duration: 2, assigneeId: "r1", progress: 50, predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result } = runCPM(tasks, cal, "2024-01-15", []);
    const { placed, allocations } = levelResources(tasks, result, resources, cal, []);
    expect(placed.X).toEqual({ start: "2024-01-15", finish: "2024-01-16" });
    expect(placed.Y).toEqual({ start: "2024-01-15", finish: "2024-01-18" });
    expect(allocations.Y.alloc.map(a => a.date)).toEqual(["2024-01-17", "2024-01-18"]);
    expect(allocations.Y.idle).toEqual([
      { date: "2024-01-15", reason: "daily", taskIds: ["X"] },
      { date: "2024-01-16", reason: "daily", taskIds: ["X"] },
    ]);
  });

  it("担当者未設定・工数0のタスクは稼働上限を見ずに連続配置する", () => {
    const tasks = [
      { id: "U", name: "U", parentId: null, order: 0, startDate: "2024-01-15", duration: 3, predecessors: [] },
      { id: "M", name: "M", parentId: null, order: 1, duration: 0, milestone: true, predecessors: [{ id: "U", type: "FS", lag: 0 }] },
    ];
    const { result } = runCPM(tasks, cal, "2024-01-15", []);
    const { placed, allocations } = levelResources(tasks, result, [], cal, []);
    expect(placed.U).toEqual({ start: "2024-01-15", finish: "2024-01-17" });
    expect(allocations.U).toEqual({ alloc: dailyLoads(cal, "2024-01-15", 3), idle: [] });
    expect(allocations.M).toBeUndefined();
  });

  it("同じ担当者・同じ希望日のタスクは1日1件までに直列化される", () => {
    const tasks = [
      { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "T2", name: "T2", parentId: null, order: 1, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result: cpmResult } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed, warnings } = levelResources(tasks, cpmResult, resources, cal, []);
    expect(placed.T1.start).toBe("2024-01-09");
    // T1がJan9-11を占有するため、T2はJan12(金)まで押し出される
    expect(placed.T2.start).toBe("2024-01-12");
    expect(warnings).toEqual([]);
  });

  it("進捗率が入力済みのタスクは平準化の対象外で現在の開始日に固定される", () => {
    const tasks = [
      { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-09", duration: 3, assigneeId: "r1", progress: 30, predecessors: [] },
      { id: "T2", name: "T2", parentId: null, order: 1, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result: cpmResult } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed } = levelResources(tasks, cpmResult, resources, cal, []);
    expect(placed.T1.start).toBe("2024-01-09"); // 進捗済みなので動かない
    expect(placed.T2.start).toBe("2024-01-12"); // T1の稼働をリソース使用量として尊重し押し出される
  });

  it("先行タスクを持つタスクでも手入力の開始日を後ろ倒しのみの下限として尊重する", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, startDate: "2024-01-22", duration: 2, assigneeId: "r1", predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result: cpmResult } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed } = levelResources(tasks, cpmResult, resources, cal, []);
    // 依存関係だけならAの直後(1/12〜)に置けるが、手入力の開始日1/22まで後ろ倒しされる
    expect(placed.B.start).toBe("2024-01-22");
  });

  it("手入力の開始日が依存関係の候補日より前でも前倒しはしない（後ろ倒しのみ）", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 5, assigneeId: "r1", predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, startDate: "2024-01-10", duration: 2, assigneeId: "r2", predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    ];
    const resources = [
      { id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 },
      { id: "r2", name: "R2", weeklyCapacity: 5, monthlyCapacity: 20 },
    ];
    const { result: cpmResult } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed } = levelResources(tasks, cpmResult, resources, cal, []);
    // Aは1/9〜1/15。Bの手入力開始日1/10は依存関係の候補日より前なので無視され、Aの直後になる
    expect(placed.B.start).toBe("2024-01-16");
  });

  it("固定マイルストーンの期日超過は警告に含めない（dependencyIssues.js の fixed-milestone-overrun に一本化）", () => {
    const tasks = [
      { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-09", duration: 10, assigneeId: "r1", predecessors: [] },
      {
        id: "M", name: "M", parentId: null, order: 1, duration: 0, milestone: true, milestoneMode: "fixed",
        fixedDate: "2024-01-10", predecessors: [{ id: "T1", type: "FS", lag: 0 }],
      },
    ];
    const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];
    const { result: cpmResult } = runCPM(tasks, cal, "2024-01-09", []);
    const { placed, warnings } = levelResources(tasks, cpmResult, resources, cal, []);
    expect(placed.M.finish > "2024-01-10").toBe(true);
    expect(warnings).toEqual([]);
  });
});

describe("autoScheduleStartDates", () => {
  const resources = [{ id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 }];

  it("平準化OFFでは respectManualPins:false の CPM 最短日を返す", () => {
    const tasks = [
      { id: "A", name: "A", parentId: null, order: 0, startDate: "2024-01-09", duration: 2, predecessors: [] },
      { id: "B", name: "B", parentId: null, order: 1, startDate: "2024-01-30", duration: 2, predecessors: [{ id: "A", type: "FS", lag: 0 }] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-09", [], resources, { leveling: false });
    expect(map.get("A")).toBe("2024-01-09");
    expect(map.get("B")).toBe("2024-01-11"); // 手入力の1/30を無視しAの直後へ
  });

  it("平準化ONでは平準化後の配置日を返す（＝書き戻し後に着手済みにしても表示が動かない）", () => {
    // r1 が T1・T2 を掛け持ち。CPM 上は両方 1/9 開始だが、平準化で T2 は 1/12 へ。
    const tasks = [
      { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "T2", name: "T2", parentId: null, order: 1, startDate: "2024-01-09", duration: 3, assigneeId: "r1", predecessors: [] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-09", [], resources, { leveling: true });
    expect(map.get("T1")).toBe("2024-01-09");
    expect(map.get("T2")).toBe("2024-01-12");

    // 書き戻し後、T2 を着手済み（progress>0）にしても平準化表示は 1/12 のまま
    const written = tasks.map(t => ({ ...t, startDate: map.get(t.id) }));
    const progressed = written.map(t => (t.id === "T2" ? { ...t, progress: 20 } : t));
    const { result: cpmResult } = runCPM(progressed, cal, "2024-01-09", []);
    const { placed } = levelResources(progressed, cpmResult, resources, cal, []);
    expect(placed.T2.start).toBe("2024-01-12");
  });

  it("平準化ONで容量を分け合うタスクも、書き戻し後に着手済みにして表示が動かない（着手済みも通常の優先順で確定）", () => {
    // A は別担当者の X（2日）の後続で余裕0。B は A と同じ担当者で余裕のあるタスク。
    // B は A の割当日（1/17〜1/19）を避けて 1/15・1/16・1/22 に割り当てられる。
    const res = [
      { id: "r1", name: "R1", weeklyCapacity: 5, monthlyCapacity: 20 },
      { id: "r2", name: "R2", weeklyCapacity: 5, monthlyCapacity: 20 },
    ];
    const tasks = [
      { id: "X", name: "X", parentId: null, order: 0, duration: 2, assigneeId: "r2", predecessors: [] },
      { id: "A", name: "A", parentId: null, order: 1, duration: 3, assigneeId: "r1", predecessors: [{ id: "X", type: "FS", lag: 0 }] },
      { id: "B", name: "B", parentId: null, order: 2, duration: 3, assigneeId: "r1", predecessors: [] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-15", [], res, { leveling: true });
    const written = tasks.map(t => ({ ...t, startDate: map.get(t.id) }));
    const levelOf = (ts) => {
      const { result } = runCPM(ts, cal, "2024-01-15", []);
      return levelResources(ts, result, res, cal, []);
    };
    const before = levelOf(written);
    expect(before.placed.A).toEqual({ start: "2024-01-17", finish: "2024-01-19" });
    expect(before.placed.B).toEqual({ start: "2024-01-15", finish: "2024-01-22" });

    const after = levelOf(written.map(t => (t.id === "B" ? { ...t, progress: 20 } : t)));
    expect(after.placed).toEqual(before.placed);
    expect(after.allocations.B.alloc).toEqual(before.allocations.B.alloc);
  });

  it("平準化ONでは書き戻した状態の表示と一致するまで書き戻しを繰り返す", () => {
    // 1回の書き戻しでは T2 を 1/22 とするが、書き戻し後の表示ではフロート順が入れ替わり
    // T0 が先に翌週の容量（週3人日）を使うため、T2 は 1/29 と表示される。書き戻しもそれに揃える。
    const res = [{ id: "r1", name: "R1", weeklyCapacity: 3, monthlyCapacity: 20 }];
    const tasks = [
      { id: "T0", name: "T0", parentId: null, order: 0, duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "T1", name: "T1", parentId: null, order: 1, duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "T2", name: "T2", parentId: null, order: 2, duration: 1, assigneeId: "r1", predecessors: [{ id: "T1", type: "FS", lag: 0 }] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-15", [], res, { leveling: true });
    expect(Object.fromEntries(map)).toEqual({ T0: "2024-01-23", T1: "2024-01-15", T2: "2024-01-29" });

    const written = tasks.map(t => ({ ...t, startDate: map.get(t.id) }));
    const { result } = runCPM(written, cal, deriveProjectStart(written), []);
    const { placed } = levelResources(written, result, res, cal, []);
    tasks.forEach(t => expect(placed[t.id].start).toBe(map.get(t.id)));
  });

  it("computeAutoSchedule は、書き戻しと表示の一致を上限回数内に確認できなかった場合に converged: false を返す", () => {
    // 上の「一致するまで書き戻しを繰り返す」と同じデータ。1回目の確認で T2 が動くため、1回で打ち切ると未確認になる。
    const res = [{ id: "r1", name: "R1", weeklyCapacity: 3, monthlyCapacity: 20 }];
    const tasks = [
      { id: "T0", name: "T0", parentId: null, order: 0, duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "T1", name: "T1", parentId: null, order: 1, duration: 3, assigneeId: "r1", predecessors: [] },
      { id: "T2", name: "T2", parentId: null, order: 2, duration: 1, assigneeId: "r1", predecessors: [{ id: "T1", type: "FS", lag: 0 }] },
    ];
    const ok = computeAutoSchedule(tasks, cal, "2024-01-15", [], res, { leveling: true });
    expect(ok.converged).toBe(true);
    expect(ok.startDates.get("T2")).toBe("2024-01-29");
    const capped = computeAutoSchedule(tasks, cal, "2024-01-15", [], res, { leveling: true, maxIterations: 1 });
    expect(capped.converged).toBe(false);
    // 平準化OFFは反復しないため常に一致扱い
    expect(computeAutoSchedule(tasks, cal, "2024-01-15", [], res, { leveling: false }).converged).toBe(true);
  });

  it("グループは対象外", () => {
    const tasks = [
      { id: "G", name: "G", parentId: null, order: 0, predecessors: [] },
      { id: "L", name: "L", parentId: "G", order: 0, startDate: "2024-01-09", duration: 2, predecessors: [] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-09", [], resources, { leveling: false });
    expect(map.has("G")).toBe(false);
    expect(map.get("L")).toBe("2024-01-09");
  });

  it.each([false, true])("他の長いタスクの有無にかかわらず固定期日から後続を配置する（平準化 %s）", leveling => {
    const fs = id => [{ id, type: "FS", lag: 0 }];
    const start = "2027-04-01";
    for (const [fixedDate, next] of [["2027-04-20", "2027-04-21"], ["2027-04-18", "2027-04-19"]]) {
      for (const other of [[], [{ id: "Other", order: 3, startDate: start, duration: 22 }]]) {
        const tasks = [
          { id: "A", order: 0, startDate: start, duration: 1 },
          { id: "M", order: 1, duration: 0, milestone: true, milestoneMode: "fixed", fixedDate, predecessors: fs("A") },
          { id: "B", order: 2, duration: 1, predecessors: fs("M") },
          ...other,
        ];
        const { result } = runCPM(tasks, cal, start, []);
        expect(result.get("M")).toMatchObject({ ES: "2027-04-02", LS: fixedDate, LF: fixedDate, schedStart: fixedDate });
        const display = buildDisplaySchedule(tasks, result, [], cal, [], { leveling });
        expect(display.schedule.get("M").schedFinish).toBe(fixedDate);
        const { startDates, converged } = computeAutoSchedule(tasks, cal, start, [], [], { leveling });
        expect(converged).toBe(true);
        expect(startDates.get("A")).toBe(start);
        expect(startDates.get("M")).toBe(fixedDate);
        expect(startDates.get("B")).toBe(next);
        const written = tasks.map(t => ({ ...t, startDate: startDates.get(t.id) }));
        expect(autoScheduleStartDates(written, cal, start, [], [], { leveling })).toEqual(startDates);
      }
    }
  });

  it.each([false, true])("先行のない固定点は休日・古い開始日・スプリントで翌稼働日がずれない（平準化 %s）", leveling => {
    const calendar = makeCalendar(buildHolidayMap(2027, 2027));
    const start = "2027-04-01";
    const sprint = { id: "s", name: "Future", order: 0, startDate: "2027-04-26", endDate: "2027-04-30" };
    for (const [fixedDate, next, sprintIds] of [
      ["2027-04-18", "2027-04-19", []], // 日曜
      ["2027-05-03", "2027-05-06", []], // 祝日が連続
      ["2027-04-20", "2027-04-21", ["s"]], // 期日より遅いスプリント
    ]) {
      for (const startDate of [fixedDate, null, "2027-05-10"]) {
        const tasks = [
          { id: "M", name: "M", order: 0, startDate, duration: 0, milestone: true, milestoneMode: "fixed", fixedDate, sprintIds },
          { id: "B", name: "B", order: 1, startDate: start, duration: 1, predecessors: [{ id: "M", type: "FS", lag: 0 }] },
        ];
        const dates = autoScheduleStartDates(tasks, calendar, start, [sprint], [], { leveling });
        expect(dates.get("M")).toBe(fixedDate);
        expect(dates.get("B")).toBe(next);
        const written = tasks.map(t => ({ ...t, startDate: dates.get(t.id) }));
        const { result } = runCPM(written, calendar, start, [sprint]);
        const { schedule } = buildDisplaySchedule(written, result, [], calendar, [sprint], { leveling });
        expect(schedule.get("M").schedStart).toBe(fixedDate);
        expect(schedule.get("B").schedStart).toBe(next);
        expect(detectSprintConflicts(written, [sprint], schedule)).toHaveLength(sprintIds.length);
        expect(autoScheduleStartDates(written, calendar, start, [sprint], [], { leveling })).toEqual(dates);
      }
    }
  });

  it("平準化OFFでも、余裕のある固定マイルストーンの後続タスクはマイルストーンの表示日（期日）より後に書き戻す", () => {
    // C が長いため M（期日 1/31）には余裕があり、M の ES は 1/12・表示日（LS）は 1/31 になる。
    // CPM の ES だけで書き戻すと B が 1/15 になり、表示上 M より前に開始してしまう。
    const tasks = [
      { id: "C", name: "C", parentId: null, order: 0, startDate: "2024-01-09", duration: 30, predecessors: [] },
      { id: "A", name: "A", parentId: null, order: 1, startDate: "2024-01-09", duration: 3, predecessors: [] },
      {
        id: "M", name: "M", parentId: null, order: 2, duration: 0, milestone: true, milestoneMode: "fixed",
        fixedDate: "2024-01-31", predecessors: [{ id: "A", type: "FS", lag: 0 }],
      },
      { id: "B", name: "B", parentId: null, order: 3, duration: 2, predecessors: [{ id: "M", type: "FS", lag: 0 }] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-09", [], resources, { leveling: false });
    expect(map.get("M")).toBe("2024-01-31"); // 固定マイルストーン自身は従来どおり LS
    expect(map.get("B")).toBe("2024-02-01");
    expect(map.get("A")).toBe("2024-01-09"); // それ以外は従来どおり最短
  });

  it("平準化OFFでは固定マイルストーンの期日超過時も、書き戻す自身の日付は LS（期日）のまま", () => {
    const tasks = [
      { id: "T1", name: "T1", parentId: null, order: 0, startDate: "2024-01-09", duration: 10, predecessors: [] },
      {
        id: "M", name: "M", parentId: null, order: 1, duration: 0, milestone: true, milestoneMode: "fixed",
        fixedDate: "2024-01-10", predecessors: [{ id: "T1", type: "FS", lag: 0 }],
      },
      { id: "B", name: "B", parentId: null, order: 2, duration: 1, predecessors: [{ id: "M", type: "FS", lag: 0 }] },
    ];
    const map = autoScheduleStartDates(tasks, cal, "2024-01-09", [], resources, { leveling: false });
    expect(map.get("M")).toBe("2024-01-10");
    expect(map.get("B")).toBe("2024-01-24"); // T1 終了（1/22）→ M 最早日 1/23 → B は 1/24
  });
});

describe("buildDisplaySchedule", () => {
  const res = [{ id: "r1", name: "R1", weeklyCapacity: 2, monthlyCapacity: 20 }];
  const tasks = [
    { id: "G", name: "G", parentId: null, order: 0, predecessors: [] },
    { id: "T", name: "T", parentId: "G", order: 0, startDate: "2024-01-15", duration: 3, assigneeId: "r1", predecessors: [] },
    { id: "M", name: "M", parentId: "G", order: 1, duration: 0, milestone: true, predecessors: [{ id: "T", type: "FS", lag: 0 }] },
  ];

  it("平準化OFFでは CPM の日程に連続配分の日別割当を付け、CPM の結果自体は書き換えない", () => {
    const { result } = runCPM(tasks, cal, "2024-01-15", []);
    const { schedule, levelWarnings } = buildDisplaySchedule(tasks, result, res, cal, [], { leveling: false });
    expect(levelWarnings).toEqual([]);
    expect(schedule.get("T").schedFinish).toBe("2024-01-17");
    expect(schedule.get("T").allocation).toEqual({ alloc: dailyLoads(cal, "2024-01-15", 3), idle: [] });
    expect(schedule.get("M").allocation).toBeUndefined();
    expect(schedule.get("G").allocation).toBeUndefined();
    expect(result.get("T").allocation).toBeUndefined();
  });

  it("平準化ONでは延長後の日程と日別割当を使い、後続タスクとサマリーにも反映する", () => {
    const { result } = runCPM(tasks, cal, "2024-01-15", []);
    const { schedule, levelWarnings } = buildDisplaySchedule(tasks, result, res, cal, [], { leveling: true });
    expect(levelWarnings).toEqual([]);
    expect(schedule.get("T")).toMatchObject({ schedStart: "2024-01-15", schedFinish: "2024-01-22" });
    expect(schedule.get("T").allocation.alloc.map(a => a.date)).toEqual(["2024-01-15", "2024-01-16", "2024-01-22"]);
    expect(schedule.get("M").schedStart).toBe("2024-01-23");
    expect(schedule.get("G")).toMatchObject({ schedStart: "2024-01-15", schedFinish: "2024-01-23", isSummary: true });
    expect(result.get("T").schedFinish).toBe("2024-01-17");
  });
});

describe("earliestSprintFloor", () => {
  const sprintById = {
    sp1: { id: "sp1", startDate: "2024-01-10" },
    sp2: { id: "sp2", startDate: "2024-01-05" },
    sp3: { id: "sp3", startDate: "" },
  };
  it("複数スプリントのうち最も早い開始日を返す", () => {
    expect(earliestSprintFloor(["sp1", "sp2"], sprintById, cal)).toBe("2024-01-05");
  });
  it("開始日未設定のスプリントは無視する", () => {
    expect(earliestSprintFloor(["sp3"], sprintById, cal)).toBe(null);
  });
  it("スプリント未指定はnull", () => {
    expect(earliestSprintFloor(undefined, sprintById, cal)).toBe(null);
  });
});

describe("dailyLoads", () => {
  it("端数のある工数は最終稼働日にのみ端数を割り当てる", () => {
    const loads = dailyLoads(cal, "2024-01-09", 2.5);
    expect(loads).toEqual([
      { date: "2024-01-09", load: 1 },
      { date: "2024-01-10", load: 1 },
      { date: "2024-01-11", load: 0.5 },
    ]);
  });
  it("duration<=0は空配列", () => {
    expect(dailyLoads(cal, "2024-01-09", 0)).toEqual([]);
  });
});

describe("topoOrder", () => {
  it("依存関係に沿った位相順序を返す", () => {
    const order = topoOrder(["a", "b", "c"], { b: [{ id: "a" }], c: [{ id: "b" }] });
    expect(order).toEqual(["a", "b", "c"]);
  });
  it("循環がある場合でも全IDを漏らさずフォールバックで返す", () => {
    const order = topoOrder(["a", "b"], { a: [{ id: "b" }], b: [{ id: "a" }] });
    expect(new Set(order)).toEqual(new Set(["a", "b"]));
  });
});

describe("deriveProjectStart", () => {
  it("開始日を持つタスクのうち最も早い日付を返す", () => {
    const tasks = [
      { id: "a", startDate: "2024-03-01" },
      { id: "b", startDate: "2024-02-15" },
      { id: "c" },
    ];
    expect(deriveProjectStart(tasks, "2024-01-01")).toBe("2024-02-15");
  });
  it("開始日を持つタスクが無い場合は fallback を返す", () => {
    expect(deriveProjectStart([{ id: "a" }, { id: "b" }], "2024-01-01")).toBe("2024-01-01");
  });
  it("空配列・未定義でも fallback を返す", () => {
    expect(deriveProjectStart([], "2024-01-01")).toBe("2024-01-01");
    expect(deriveProjectStart(undefined, "2024-01-01")).toBe("2024-01-01");
  });
});

describe("fixed calendar recurring tasks", () => {
  const recurring = (changes = {}) => ({ id: "R", name: "Review", parentId: null, order: 10, duration: 2, startDate: "2024-01-13", predecessors: [], assigneeId: "r", recurrence: { frequency: "weekly", interval: 1, endDate: "2024-01-20" }, ...changes });
  const resource = { id: "r", name: "Reviewer", weeklyCapacity: 5, monthlyCapacity: 20 };
  it("averages active occurrences and keeps the parent mean while preserving the raw baseline", () => {
    const tasks = [
      { id: "G", parentId: null, order: 0 },
      recurring({ parentId: "G", progress: 20, occurrenceOverrides: { "2024-01-13": { progress: 100 }, "2024-01-20": { progress: 50, skipped: true } } }),
      { id: "A", parentId: "G", order: 1, duration: 1, startDate: "2024-01-09", progress: 40 },
    ];
    const before = structuredClone(tasks);
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    for (const leveling of [false, true]) {
      const { schedule } = buildDisplaySchedule(tasks, cpm.result, [resource], cal, [], { leveling });
      expect(schedule.get("R")).toMatchObject({ progress: 100, schedStart: "2024-01-13", schedFinish: "2024-01-21", recurrenceMetadata: { activeOccurrenceCount: 1, skippedOccurrenceCount: 1 } });
      expect(schedule.get("R").occurrences.map(o => [o.progress, o.skipped])).toEqual([[100, false], [50, true]]);
      expect(schedule.get("G").progress).toBe(70);
    }
    expect(tasks).toEqual(before);
  });

  it("excludes skipped dates before rounding in both display modes", () => {
    const tasks = [recurring({ progress: 100, occurrenceOverrides: {
      "2024-01-13": { progress: 99.6 }, "2024-01-20": { progress: 0, skipped: true },
    } })];
    const original = structuredClone(tasks);
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    for (const leveling of [false, true]) {
      const { schedule } = buildDisplaySchedule(tasks, cpm.result, [resource], cal, [], { leveling });
      expect(schedule.get("R")).toMatchObject({ progress: 99.6, schedStart: "2024-01-13", schedFinish: "2024-01-21" });
    }
    expect(tasks).toEqual(original);
  });

  it("uses 0 internally for all-skipped series with explicit counts, retaining boundaries", () => {
    const tasks = [recurring({ progress: 80, occurrenceOverrides: { "2024-01-13": { skipped: true }, "2024-01-20": { skipped: true } } })];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    expect(result.get("R")).toMatchObject({ progress: 0, schedStart: "2024-01-13", schedFinish: "2024-01-21", recurrenceMetadata: { occurrenceCount: 2, activeOccurrenceCount: 0, skippedOccurrenceCount: 2 } });
    expect(result.get("R").occurrences.map(o => o.progress)).toEqual([80, 80]);
  });

  it("adds horizon extensions at the unchanged inherited baseline and revives dormant status", () => {
    const original = recurring({ progress: 0, recurrence: { frequency: "weekly", interval: 1, endDate: "2024-01-13" }, occurrenceOverrides: { "2024-01-13": { progress: 100 }, "2024-01-27": { progress: 70, skipped: true } } });
    expect(runCPM([original], cal, "2024-01-09", []).result.get("R").progress).toBe(100);
    const expanded = { ...original, recurrence: { ...original.recurrence, endDate: "2024-01-27" } };
    const summary = runCPM([expanded], cal, "2024-01-09", []).result.get("R");
    expect(summary.progress).toBe(50);
    expect(summary.occurrences.map(o => [o.progress, o.skipped])).toEqual([[100, false], [0, false], [70, true]]);
    expect(original.progress).toBe(0);
    expect(original.occurrenceOverrides["2024-01-27"]).toEqual({ progress: 70, skipped: true });
  });

  it("skipped occurrences release capacity without removing their dates or dependency constraints", () => {
    const tasks = [
      recurring({ startDate: "2024-01-09", duration: 2, recurrence: { frequency: "daily", interval: 1, endDate: "2024-01-09" }, occurrenceOverrides: { "2024-01-09": { skipped: true, progress: 60, endDate: "2024-01-09" } } }),
      { id: "A", parentId: null, order: 0, duration: 1, startDate: "2024-01-09", assigneeId: "r" },
      { id: "successor", parentId: null, duration: 1, predecessors: [{ id: "R", occurrenceDate: "2024-01-09", type: "FS", lag: 0 }] },
    ];
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    for (const leveling of [false, true]) {
      const { schedule, levelWarnings } = buildDisplaySchedule(tasks, cpm.result, [resource], cal, [], { leveling });
      expect(schedule.get("A").schedStart).toBe("2024-01-09");
      expect(schedule.get("successor").schedStart).toBe("2024-01-10");
      expect(schedule.get("R").occurrences[0]).toMatchObject({ schedStart: "2024-01-09", schedFinish: "2024-01-09", progress: 60, skipped: true, allocation: { alloc: [] } });
      expect(levelWarnings).toEqual([]);
    }
    const restored = [{ ...tasks[0], occurrenceOverrides: { "2024-01-09": { ...tasks[0].occurrenceOverrides["2024-01-09"], skipped: false } } }, ...tasks.slice(1)];
    const restoredCPM = runCPM(restored, cal, "2024-01-09", []);
    const { schedule, levelWarnings } = buildDisplaySchedule(restored, restoredCPM.result, [resource], cal, [], { leveling: true });
    expect(schedule.get("R").occurrences[0].progress).toBe(60);
    expect(schedule.get("R").occurrences[0].allocation.alloc).toEqual([{ date: "2024-01-09", load: 2 }]);
    expect(schedule.get("A").schedStart).toBe("2024-01-10");
    expect(levelWarnings.map(w => w.code)).toEqual(["fixed-occurrence-capacity-exceeded"]);
  });
  it("preserves weekend/holiday dates under CPM, sprints, progress and leveling", () => {
    const tasks = [recurring({ progress: 50, sprintIds: ["future"], predecessors: [{ id: "P", type: "FS", lag: 0 }] }), { id: "P", parentId: null, order: 0, duration: 5, startDate: "2024-02-01" }];
    const sprints = [{ id: "future", startDate: "2024-03-01" }];
    for (const respectManualPins of [true, false]) {
      const cpm = runCPM(tasks, cal, "2024-01-01", sprints, { respectManualPins });
      for (const leveling of [true, false]) {
        const { schedule } = buildDisplaySchedule(tasks, cpm.result, [resource], cal, sprints, { leveling });
        expect(schedule.get("R").occurrences.map(o => [o.schedStart, o.schedFinish])).toEqual([["2024-01-13", "2024-01-14"], ["2024-01-20", "2024-01-21"]]);
        expect(schedule.get("R").occurrences[0].allocation.alloc).toEqual([{ date: "2024-01-13", load: 1 }, { date: "2024-01-14", load: 1 }]);
      }
    }
  });
  it("reserves fixed slots before movable work even when the movable task sorts first", () => {
    const tasks = [{ id: "A", parentId: null, order: 0, duration: 1, startDate: "2024-01-09", assigneeId: "r" }, recurring({ startDate: "2024-01-09", duration: 1, recurrence: { frequency: "daily", interval: 1, endDate: "2024-01-09" } })];
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    const { schedule } = buildDisplaySchedule(tasks, cpm.result, [resource], cal, [], { leveling: true });
    expect(schedule.get("R").occurrences[0].schedStart).toBe("2024-01-09");
    expect(schedule.get("A").schedStart).toBe("2024-01-10");
    expect(schedule.get("A").allocation.alloc).toEqual([{ date: "2024-01-10", load: 1 }]);
  });
  it("reserves weekly capacity for weekend occurrences before weekday movable work", () => {
    const tasks = [recurring({ recurrence: { frequency: "weekly", interval: 1, endDate: "2024-01-13" } }), { id: "A", parentId: null, order: 0, duration: 1, startDate: "2024-01-09", assigneeId: "r" }];
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    const { schedule } = buildDisplaySchedule(tasks, cpm.result, [{ ...resource, weeklyCapacity: 2 }], cal, [], { leveling: true });
    expect(schedule.get("A").schedStart).toBe("2024-01-15");
  });
  it("reports fixed over-capacity without shifting or stretching the occurrence", () => {
    const tasks = [recurring({ recurrence: { frequency: "weekly", interval: 1, endDate: "2024-01-13" }, occurrenceOverrides: { "2024-01-13": { endDate: "2024-01-13" } } })];
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    for (const leveling of [true, false]) {
      const { schedule, levelWarnings } = buildDisplaySchedule(tasks, cpm.result, [resource], cal, [], { leveling });
      expect(schedule.get("R").occurrences[0]).toMatchObject({ schedStart: "2024-01-13", schedFinish: "2024-01-13", allocation: { overCapacity: true, alloc: [{ date: "2024-01-13", load: 2 }] } });
      expect(levelWarnings).toContainEqual(expect.objectContaining({ code: "fixed-occurrence-capacity-exceeded", taskId: "R", params: expect.objectContaining({ occurrenceDate: "2024-01-13" }) }));
    }
  });
  it("resolves specific occurrence dependencies using overridden actual finish and series rollup", () => {
    const tasks = [recurring({ duration: 1, occurrenceOverrides: { "2024-01-13": { startDate: "2024-01-14", endDate: "2024-01-16" } } }),
      { id: "specific", parentId: null, order: 20, duration: 1, predecessors: [{ id: "R", occurrenceDate: "2024-01-13", type: "FS", lag: 0 }] },
      { id: "rollup", parentId: null, order: 21, duration: 1, predecessors: [{ id: "R", type: "FS", lag: 0 }] }];
    const cpm = runCPM(tasks, cal, "2024-01-09", [], { respectManualPins: false });
    expect(cpm.result.get("specific").schedStart).toBe("2024-01-17");
    expect(cpm.result.get("rollup").schedStart).toBe("2024-01-22");
  });
  it("does not return series origins or synthetic IDs for automatic writeback", () => {
    const tasks = [recurring(), { id: "A", parentId: null, order: 0, duration: 1, startDate: "2024-01-09", predecessors: [{ id: "R", type: "FS", lag: 0 }] }];
    const before = structuredClone(tasks);
    for (const leveling of [false, true]) {
      const startDates = autoScheduleStartDates(tasks, cal, "2024-01-09", [], [resource], { leveling });
      expect([...startDates.keys()]).toEqual(["A"]);
      expect(startDates.get("A")).toBe("2024-01-22");
    }
    expect(tasks).toEqual(before);
  });
  it("treats imported internal marker names as ordinary extension data", () => {
    const tasks = [recurring({ isOccurrence: true, isRecurringSummary: true }), { id: "A", parentId: null, duration: 1, startDate: "2024-01-13", endDate: "2024-01-14", isOccurrence: true }];
    const cpm = runCPM(tasks, cal, "2024-01-09", []);
    expect(cpm.result.get("R").occurrences).toHaveLength(2);
    expect(cpm.result.get("A").schedStart).toBe("2024-01-15");
  });
});


describe("workday successors of fixed calendar occurrences", () => {
  it.each(["SS", "FF", "SF"])("keeps normal successors on workdays and satisfies %s at a weekend boundary", type => {
    const tasks = [
      { id: "R", name: "Weekend", parentId: null, duration: 2, startDate: "2024-01-13", recurrence: { frequency: "daily", interval: 1, endDate: "2024-01-13" } },
      { id: "A", name: "Normal", parentId: null, duration: 1, predecessors: [{ id: "R", occurrenceDate: "2024-01-13", type, lag: 0 }] },
    ];
    const { result } = runCPM(tasks, cal, "2024-01-09", []);
    expect(result.get("A").schedStart).toBe("2024-01-15");
    expect(result.get("A").schedFinish).toBe("2024-01-15");
  });
});


describe("project end follows actual recurring occurrence finishes", () => {
  const movedSeries = (id, origin, startDate) => ({
    id, name: id, parentId: null, order: 0, startDate: origin, duration: 1,
    recurrence: { frequency: "daily", interval: 1, endDate: origin },
    occurrenceOverrides: { [origin]: { startDate } },
  });
  it.each([true, false])("does not floor the finish at the stored origin with respectManualPins=%s", respectManualPins => {
    const tasks = [movedSeries("R", "2024-01-10", "2024-01-01")];
    const projectStart = deriveProjectStart(tasks);
    const { result, projectEnd } = runCPM(tasks, cal, projectStart, [], { respectManualPins });
    expect(projectStart).toBe("2024-01-10");
    expect(result.get("R").schedFinish).toBe("2024-01-01");
    expect(projectEnd).toBe("2024-01-01");
    expect(tasks[0].startDate).toBe("2024-01-10");
  });
  it("uses the latest actual leaf finish when all occurrences precede their origins", () => {
    const tasks = [movedSeries("R", "2024-01-10", "2024-01-01"), movedSeries("S", "2024-01-20", "2024-01-03")];
    expect(runCPM(tasks, cal, deriveProjectStart(tasks), []).projectEnd).toBe("2024-01-03");
  });
  it("keeps projectStart as the fallback when there are no scheduled leaves", () => {
    expect(runCPM([], cal, "2024-01-10", []).projectEnd).toBe("2024-01-10");
    const tasks = [{ id: "empty", startDate: "2024-01-31", duration: 1,
      recurrence: { frequency: "monthly", interval: 1, monthDay: "start", endDate: "2024-01-31" } }];
    expect(runCPM(tasks, cal, "2024-01-31", []).projectEnd).toBe("2024-01-31");
  });
});
