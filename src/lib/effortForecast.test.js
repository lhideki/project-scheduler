import { describe, it, expect } from "vitest";
import { buildHolidayMap, makeCalendar } from "./calendar.js";
import { forecastEffort } from "./effortForecast.js";

const work = { id: "build", name: "Build", startDate: "2026-09-01", duration: 10, progress: 30 };
const calendar = exceptions => makeCalendar(buildHolidayMap(2026, 2026), exceptions);
const single = (change = {}, asOf = "2026-09-08", cal = calendar()) =>
  forecastEffort([{ ...work, ...change }], asOf, cal)[0];

describe("forecastEffort", () => {
  it("reproduces #13 without modifying the input or clipping elapsed days at the planned finish", () => {
    const tasks = Object.freeze([Object.freeze({ ...work })]);
    expect(forecastEffort(tasks, "2026-09-08", calendar())).toEqual([expect.objectContaining({
      id: "build", startDate: "2026-09-01", plannedDays: 10, progress: 30,
      elapsedWorkdays: 6, forecastTotalDays: 20, forecastRemainingDays: 14,
      differenceDays: 10, recommendedDays: 20, reason: "extension",
    })]);
    expect(single({ duration: 2 })).toMatchObject({ elapsedWorkdays: 6, recommendedDays: 20, differenceDays: 18 });
  });

  it("counts both endpoints only on working days, including Japanese holidays and exceptions", () => {
    expect(single({}, "2026-09-01").elapsedWorkdays).toBe(1);
    expect(single({}, "2026-09-06").elapsedWorkdays).toBe(4);
    expect(single({ startDate: "2026-09-05" }, "2026-09-07").elapsedWorkdays).toBe(1);
    // 9/19–23 are nonworking days in the built-in Japanese calendar.
    expect(single({ startDate: "2026-09-18" }, "2026-09-24").elapsedWorkdays).toBe(2);
    expect(single({}, "2026-09-08", calendar([
      { date: "2026-09-01", type: "holiday" },
      { date: "2026-09-06", type: "workday" },
      { date: "2026-09-08", type: "holiday" },
    ])).elapsedWorkdays).toBe(5);
  });

  it("supports fractional progress and effort, rounds to hundredths and never proposes shortening", () => {
    expect(single({ progress: 37.5, duration: 15.5 })).toMatchObject({
      forecastTotalDays: 16, forecastRemainingDays: 10, recommendedDays: 16, differenceDays: 0.5,
    });
    expect(single({ progress: 45 })).toMatchObject({
      forecastTotalDays: 13.33, forecastRemainingDays: 7.33, differenceDays: 3.33, recommendedDays: 13.33,
    });
    expect(single({ progress: 60 })).toMatchObject({ differenceDays: 0, recommendedDays: null, reason: "within-plan" });
    expect(single({ progress: 75 })).toMatchObject({ differenceDays: -2, recommendedDays: null, reason: "within-plan" });
  });

  it("compares the estimate with planned effort at the same decimal precision as the WBS", () => {
    expect(single({ progress: 99, duration: 1.005 }, "2026-09-01")).toMatchObject({
      plannedDays: 1.005, forecastTotalDays: 1.01, differenceDays: 0, recommendedDays: null, reason: "within-plan",
    });
    expect(single({ progress: 99, duration: 1.0049999999999997 }, "2026-09-01")).toMatchObject({
      forecastTotalDays: 1.01, differenceDays: 0.01, recommendedDays: 1.01, reason: "extension",
    });
  });

  it("uses the rounded total for the difference and extension at half-hundredth boundaries", () => {
    expect(single({ progress: 32, duration: 3.12 }, "2026-09-01")).toMatchObject({
      forecastTotalDays: 3.13, forecastRemainingDays: 2.13, differenceDays: 0.01,
      recommendedDays: 3.13, reason: "extension",
    });
    expect(single({ progress: 32, duration: 9.38 }, "2026-09-03")).toMatchObject({
      forecastTotalDays: 9.38, forecastRemainingDays: 6.38, differenceDays: 0,
      recommendedDays: null, reason: "within-plan",
    });
  });

  it.each([
    [8.96, "2026-09-09", 7, 78.12, 78.13, 71.13],
    [70.4, "2026-09-15", 11, 15.62, 15.63, 4.63],
  ])("rounds the exact total up at a half-hundredth with %s%% progress", (progress, date, elapsedWorkdays, duration, total, remaining) => {
    expect(single({ progress, duration }, date)).toMatchObject({
      elapsedWorkdays, forecastTotalDays: total, forecastRemainingDays: remaining,
      differenceDays: 0.01, recommendedDays: total, reason: "extension",
    });
    expect(single({ progress, duration: total }, date)).toMatchObject({
      differenceDays: 0, recommendedDays: null, reason: "within-plan",
    });
  });

  it("does not round a total just below a decimal tie up to an extension", () => {
    expect(single({ progress: 8.960000000000003, duration: 78.12 }, "2026-09-09")).toMatchObject({
      forecastTotalDays: 78.12, forecastRemainingDays: 71.12,
      differenceDays: 0, recommendedDays: null, reason: "within-plan",
    });
  });

  it("leaves groups, milestones, recurrence and resource-limited work out of the extension list", () => {
    const tasks = [
      { ...work, id: "group" }, { ...work, parentId: "group", assigneeId: "r" },
      { ...work, id: "end", milestone: true, duration: 0 },
      { ...work, id: "weekly", recurrence: { frequency: "weekly", count: 2 } },
    ];
    const results = forecastEffort(tasks, "2026-09-08", calendar(), { leveling: true });
    expect(results.map(row => row.reason)).toEqual(["group", "capacity-review", "milestone", "recurring"]);
    expect(results.every(row => row.recommendedDays === null)).toBe(true);
    expect(results[1].forecastTotalDays).toBe(20);
    expect(forecastEffort(tasks, "2026-09-08", calendar(), { leveling: false })[1].recommendedDays).toBe(20);
  });

  it.each([
    [{ progress: 0 }, "not-started"], [{ progress: undefined }, "missing-progress"],
    [{ progress: 100 }, "completed"], [{ duration: 0 }, "no-effort"],
    [{ startDate: undefined }, "missing-start"], [{ startDate: "2026-09-09" }, "future-start"],
    [{ progress: 1e-300 }, "out-of-range"], [{ duration: 1e308 }, "out-of-range"],
  ])("does not extend %j (%s)", (change, reason) => {
    expect(single(change)).toMatchObject({ reason, recommendedDays: null });
    expect(single(change)).not.toHaveProperty("forecastTotalDays");
  });

  it("rejects invalid reference dates before invoking the working-day loop", () => {
    expect(() => single({}, "2026-02-29")).toThrow();
    expect(single({ startDate: "2026-09-05" }, "2026-09-06")).toMatchObject({ reason: "no-workdays", recommendedDays: null });
  });
});
