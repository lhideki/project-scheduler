import { describe, it, expect } from "vitest";
import { buildHolidayMap, makeCalendar } from "./calendar.js";
import {
  dailyLoads, displayAllocationDays, createCapacityLedger, allocateWork, commitAllocation,
  consecutiveDateRuns, idleSegments, allocationProgressPoint, ALLOCATION_SEARCH_WORKDAYS,
} from "./workAllocation.js";

// 2024-01-15(月)〜2024-02-09 は土日以外の非稼働日が無い期間。
const cal = makeCalendar(buildHolidayMap(2024, 2024));
const res = (weeklyCapacity, monthlyCapacity) => ({ id: "r1", name: "R1", weeklyCapacity, monthlyCapacity });

describe("dailyLoads", () => {
  it("端数を日数に含めない境界でも最終日の1人日を落とさない", () => {
    for (const whole of [1, 2, 5, 10]) {
      const duration = whole + 1e-9;
      const loads = dailyLoads(cal, "2024-01-15", duration);
      expect(loads.map(a => a.load)).toEqual(Array(whole).fill(1));
      expect(loads.at(-1).date).toBe(cal.endFromStart("2024-01-15", duration));
    }
  });

  it("初日のごく小さな正の工数を1人日へ切り上げない", () => {
    for (const duration of [Number.MIN_VALUE, 0.1 + 0.2 - 0.3, 1e-10, 1e-9, 1e-6]) {
      expect(dailyLoads(cal, "2024-01-15", duration)).toEqual([{ date: "2024-01-15", load: duration }]);
    }
  });

  it("日数をまたいだ端数だけを週末明けに配分し、元の工数を保つ", () => {
    for (const duration of [1.000000002, 1.005, 1.999999999, 2]) {
      const loads = dailyLoads(cal, "2024-01-19", duration);
      expect(loads.map(a => a.date)).toEqual(["2024-01-19", "2024-01-22"]);
      expect(loads.map(a => a.load)).toEqual([1, duration - 1]);
    }
  });
});

describe("displayAllocationDays", () => {
  it("日別割当と週合計の端数を保持し、加減算の誤差を表示しない", () => {
    const loads = dailyLoads(cal, "2024-01-15", 1.005);
    expect(displayAllocationDays(loads[1].load)).toBe(0.005);
    expect(displayAllocationDays(loads[0].load + loads[1].load)).toBe(1.005);
    expect(displayAllocationDays(0.1 + 0.2)).toBe(0.3);
    expect(displayAllocationDays(0)).toBe(0);
  });

  it("平準化した部分割当や小さな正の負荷を0にしない", () => {
    const r = allocateWork(createCapacityLedger(), res(1.004, 0), cal, "2024-01-15", 1.01);
    expect(r.alloc.map(a => displayAllocationDays(a.load))).toEqual([1, 0.004, 0.006]);
    expect(displayAllocationDays(0.000001)).toBe(0.000001);
    expect(displayAllocationDays(0.0000000001)).toBe(0.0000000001);
  });
});

describe("allocateWork", () => {
  it("早い日から日次・週次・月次の残りの最小値を割り当てる", () => {
    const r = allocateWork(createCapacityLedger(), res(2, 20), cal, "2024-01-15", 3);
    expect(r.ok).toBe(true);
    expect(r.alloc).toEqual([
      { date: "2024-01-15", load: 1 },
      { date: "2024-01-16", load: 1 },
      { date: "2024-01-22", load: 1 },
    ]);
    expect(r.idle.map(d => d.reason)).toEqual(["weekly", "weekly", "weekly"]);
  });

  it("小数の上限では1人日未満の日が生じ、その理由を limitedBy に記録する", () => {
    const r = allocateWork(createCapacityLedger(), res(2.5, 20), cal, "2024-01-15", 3);
    expect(r.alloc).toEqual([
      { date: "2024-01-15", load: 1 },
      { date: "2024-01-16", load: 1 },
      { date: "2024-01-17", load: 0.5, limitedBy: "weekly" },
      { date: "2024-01-22", load: 0.5 },
    ]);
    expect(r.alloc.reduce((s, a) => s + a.load, 0)).toBe(3);
  });

  it("月次上限に達した月の残りは monthly の非割当になる", () => {
    const r = allocateWork(createCapacityLedger(), res(0, 2), cal, "2024-01-30", 3);
    expect(r.alloc.map(a => a.date)).toEqual(["2024-01-30", "2024-01-31", "2024-02-01"]);
    const r2 = allocateWork(createCapacityLedger(), res(0, 2), cal, "2024-01-29", 3);
    expect(r2.alloc.map(a => a.date)).toEqual(["2024-01-29", "2024-01-30", "2024-02-01"]);
    expect(r2.idle).toEqual([{ date: "2024-01-31", reason: "monthly" }]);
  });

  it("上限値0・未設定は上限なし（日次1人日のみ）として扱う", () => {
    const r = allocateWork(createCapacityLedger(), res(0, undefined), cal, "2024-01-15", 6);
    expect(r.alloc.map(a => a.date)).toEqual(dailyLoads(cal, "2024-01-15", 6).map(a => a.date));
    expect(r.idle).toEqual([]);
  });

  it("台帳に登録済みの割当を差し引き、その日を埋めているタスクを記録する", () => {
    const ledger = createCapacityLedger();
    commitAllocation(ledger, "r1", "A", [{ date: "2024-01-15", load: 1 }, { date: "2024-01-16", load: 0.5 }]);
    const r = allocateWork(ledger, res(5, 20), cal, "2024-01-15", 2, { pinned: true });
    expect(r.alloc).toEqual([
      { date: "2024-01-16", load: 0.5, limitedBy: "daily" },
      { date: "2024-01-17", load: 1 },
      { date: "2024-01-18", load: 0.5 },
    ]);
    expect(r.idle).toEqual([{ date: "2024-01-15", reason: "daily", taskIds: ["A"] }]);
  });

  it("開始日を固定しない場合は、最初に割り当てた日より前の非割当日を記録しない", () => {
    const ledger = createCapacityLedger();
    commitAllocation(ledger, "r1", "A", [{ date: "2024-01-15", load: 1 }]);
    const r = allocateWork(ledger, res(5, 20), cal, "2024-01-15", 1);
    expect(r.alloc).toEqual([{ date: "2024-01-16", load: 1 }]);
    expect(r.idle).toEqual([]);
  });

  it("探索上限の稼働日数内に割り当てきれない場合は ok=false を返す", () => {
    const r = allocateWork(createCapacityLedger(), res(1, 20), cal, "2024-01-15", ALLOCATION_SEARCH_WORKDAYS);
    expect(r.ok).toBe(false);
  });

  it("0.01人日未満の工数も割当が空にならない", () => {
    const r = allocateWork(createCapacityLedger(), res(5, 20), cal, "2024-01-15", 0.001);
    expect(r.ok).toBe(true);
    expect(r.alloc).toEqual([{ date: "2024-01-15", load: 0.001 }]);
  });

  it("端数のある工数でも1日の割当は日次上限（1人日）を超えない", () => {
    const r = allocateWork(createCapacityLedger(), res(0, 0), cal, "2024-01-15", 1.004);
    expect(r.alloc).toEqual([{ date: "2024-01-15", load: 1 }, { date: "2024-01-16", load: 0.004 }]);
  });

  it("0.01人日未満の工数も台帳に同じ量で登録され、複数タスクの合計が週次上限を超えない", () => {
    const ledger = createCapacityLedger();
    const week1 = [];
    ["A", "B", "C"].forEach(id => {
      const r = allocateWork(ledger, res(0.01, 20), cal, "2024-01-15", 0.004);
      commitAllocation(ledger, "r1", id, r.alloc);
      r.alloc.filter(a => a.date <= "2024-01-19").forEach(a => week1.push(a.load));
      expect(r.alloc.reduce((sum, a) => sum + a.load, 0)).toBeCloseTo(0.004, 9);
    });
    // 1週目は 0.004 + 0.004 + 0.002 = 0.01 まで。C の残り 0.002 は翌週に回る
    expect(week1.reduce((a, b) => a + b, 0)).toBeCloseTo(0.01, 9);
    const c = allocateWork(ledger, res(0.01, 20), cal, "2024-01-15", 0.001);
    expect(c.alloc[0].date >= "2024-01-22").toBe(true);
  });
});

describe("consecutiveDateRuns", () => {
  it("暦日で連続する日付を区間にまとめる", () => {
    expect(consecutiveDateRuns(["2024-01-17", "2024-01-18", "2024-01-19", "2024-01-22"])).toEqual([
      { start: "2024-01-17", end: "2024-01-19" },
      { start: "2024-01-22", end: "2024-01-22" },
    ]);
    expect(consecutiveDateRuns([])).toEqual([]);
  });
});

describe("idleSegments", () => {
  it("同じ理由の非割当日は、間に割当日が無ければ土日を挟んでも1区間にまとめる", () => {
    const alloc = [{ date: "2024-01-15", load: 1 }, { date: "2024-01-16", load: 1 }, { date: "2024-01-24", load: 1 }];
    const idle = ["2024-01-17", "2024-01-18", "2024-01-19", "2024-01-22", "2024-01-23"].map(date => ({ date, reason: "weekly" }));
    expect(idleSegments(idle, alloc)).toEqual([
      { start: "2024-01-17", end: "2024-01-23", days: 5, reason: "weekly", taskIds: [] },
    ]);
  });

  it("理由が変わるか、間に割当日を挟む場合は区間を分け、日次の区間は埋めているタスクを合算する", () => {
    const alloc = [{ date: "2024-01-17", load: 1 }];
    const idle = [
      { date: "2024-01-15", reason: "daily", taskIds: ["A"] },
      { date: "2024-01-16", reason: "daily", taskIds: ["B"] },
      { date: "2024-01-18", reason: "daily", taskIds: ["A"] },
      { date: "2024-01-19", reason: "weekly" },
    ];
    expect(idleSegments(idle, alloc)).toEqual([
      { start: "2024-01-15", end: "2024-01-16", days: 2, reason: "daily", taskIds: ["A", "B"] },
      { start: "2024-01-18", end: "2024-01-18", days: 1, reason: "daily", taskIds: ["A"] },
      { start: "2024-01-19", end: "2024-01-19", days: 1, reason: "weekly", taskIds: [] },
    ]);
  });
});

describe("allocationProgressPoint", () => {
  const alloc = [
    { date: "2024-01-15", load: 1 },
    { date: "2024-01-16", load: 1 },
    { date: "2024-01-22", load: 1 },
  ];
  it("進捗率を工数に対する割合として、割当の累積から到達位置を求める", () => {
    expect(allocationProgressPoint(alloc, 0)).toEqual({ date: "2024-01-15", dayFraction: 0 });
    expect(allocationProgressPoint(alloc, 0.5)).toEqual({ date: "2024-01-16", dayFraction: 0.5 });
    expect(allocationProgressPoint(alloc, 2 / 3)).toEqual({ date: "2024-01-16", dayFraction: 1 });
    expect(allocationProgressPoint(alloc, 1)).toEqual({ date: "2024-01-22", dayFraction: 1 });
  });
  it("1人日未満の日は、その日の割当量に対する割合で位置を求める", () => {
    const partial = [{ date: "2024-01-15", load: 0.5 }, { date: "2024-01-16", load: 0.5 }];
    expect(allocationProgressPoint(partial, 0.25)).toEqual({ date: "2024-01-15", dayFraction: 0.5 });
  });
  it("割当が無ければ null", () => {
    expect(allocationProgressPoint([], 0.5)).toBeNull();
  });
});
