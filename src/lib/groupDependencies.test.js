import { describe, expect, it } from "vitest";
import { buildHolidayMap, makeCalendar } from "./calendar.js";
import { detectDependencyIssues, findDependencyCycles } from "./dependencyIssues.js";
import { computeAutoSchedule, runCPM } from "./scheduling.js";

const start = "2027-04-01";
const cal = makeCalendar(buildHolidayMap(2027, 2027));
const fs = id => [{ id, type: "FS", lag: 0 }];
const chain = (length, later = "") => Array.from({ length }, (_, i) => [
  { id: "g" + i, order: i * 2, parentId: null, predecessors: i ? fs("g" + (i - 1)) : [] },
  { id: "t" + i, order: i * 2 + 1, parentId: "g" + i, duration: 1, startDate: i ? later : start },
]).flat();

describe("グループを介した依存の順算", () => {
  it.each([13, 14, 32])("配列が逆順でも全%d工程から終了日を求める", length => {
    const tasks = chain(length).reverse();
    const { result, projectEnd } = runCPM(tasks, cal, start, []);
    expect(projectEnd).toBe(cal.shift(start, length - 1));
    for (let i = 0; i < length; ++i) {
      const date = cal.shift(start, i);
      expect(result.get("t" + i).schedStart).toBe(date);
      expect(result.get("g" + i).schedFinish).toBe(date);
    }
    expect(detectDependencyIssues(tasks, result, cal)).toEqual([]);
  });

  it.each([false, true])("古い開始日を初回の実行で解消し、再実行しても動かない（平準化 %s）", leveling => {
    const tasks = chain(14, "2027-06-01");
    expect(runCPM(tasks, cal, start, []).result.get("t13").schedStart).toBe("2027-06-01");
    const auto = computeAutoSchedule(tasks, cal, start, [], [], { leveling });
    expect(auto.converged).toBe(true);
    expect(auto.startDates.size).toBe(14);
    expect(auto.startDates.get("t12")).toBe("2027-04-19");
    expect(auto.startDates.get("t13")).toBe("2027-04-20");
    const written = tasks.map(t => auto.startDates.has(t.id) ? { ...t, startDate: auto.startDates.get(t.id) } : t);
    expect(computeAutoSchedule(written, cal, start, [], [], { leveling })).toEqual(auto);
  });

  it("入れ子の最早開始・最遅終了を使い、通常の依存との合流も解決する", () => {
    const tasks = [
      { id: "A", parentId: null, order: 0 },
      { id: "B", parentId: "A", order: 1 },
      { id: "early", parentId: "B", order: 2, startDate: start, duration: 2 },
      { id: "late", parentId: "A", order: 3, startDate: "2027-04-08", duration: 1 },
      { id: "parallel", parentId: null, order: 4, duration: 1, predecessors: [{ id: "A", type: "SS", lag: 1 }] },
      { id: "after", parentId: null, order: 5, duration: 1, predecessors: [...fs("A"), ...fs("parallel")] },
    ];
    const { result } = runCPM(tasks.reverse(), cal, start, []);
    expect(result.get("parallel").schedStart).toBe("2027-04-02");
    expect(result.get("after").schedStart).toBe("2027-04-09");
  });

  it("循環のあるグループでも処理を終え、依存の診断に必要な全行を残す", () => {
    const tasks = chain(3);
    tasks[0].predecessors = fs("g2");
    const { result } = runCPM(tasks, cal, start, []);
    expect(result.size).toBe(tasks.length);
    expect(findDependencyCycles(tasks)).toHaveLength(1);
    expect(detectDependencyIssues(tasks, result, cal).some(issue => issue.code === "dependency-cycle")).toBe(true);
  });
});
