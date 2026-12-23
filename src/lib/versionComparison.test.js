import { describe, expect, it } from "vitest";
import { buildFlatList } from "./taskTree.js";
import { compareVersion } from "./versionComparison.js";
import { normalizeImportedProject, prepareProjectImport } from "./exportUtils.js";

const dates = (start, end = start) => ({ schedStart: start, schedFinish: end });
const day = n => `2026-10-${String(n).padStart(2, "0")}`;
const task = (id, order, parentId = null, name = id) => ({ id, name, order, parentId });
const flat = tasks => buildFlatList(tasks, new Set());
const original = [task("a", 0), task("b", 1), task("c", 2)];
const saved = { tasks: flat(original).map((row, i) => ({ ...row, ...dates(day(6 + i)) })) };
const schedule = tasks => new Map(flat(tasks).map(row => [row.id, dates(day(7))]));
const occurrence = (origin, moved = origin, other = {}) => ({ occurrenceDate: day(origin), ...dates(day(moved)), ...other });
const series = (...occurrences) => ({ ...dates(day(6), day(9)), occurrences });

describe("version comparison by task ID", () => {
  it("uses unique resources from the selected version, including for legacy and ambiguous IDs", () => {
    const resources = [{ id: "r1", name: "Original" }, { id: "r2", name: "A" }, { id: "r2", name: "B" }];
    const before = structuredClone(resources);
    const { resourcesById } = compareVersion({ ...saved, rawResources: resources }, schedule(original));
    expect(resourcesById.get("r1")?.name).toBe("Original");
    expect(resourcesById.get("r2")).toBeNull();
    expect(compareVersion(saved, schedule(original)).resourcesById.size).toBe(0);
    expect(resources).toEqual(before);
  });

  it.each([
    ["prepend", [task("x", -1), ...original], ["x", "a", "b", "c"]],
    ["insert", [...original, task("x", 0.5)], ["a", "x", "b", "c"]],
    ["remove", original.slice(1), ["b", "c"]],
    ["reorder", [task("b", -1), original[0], original[2]], ["b", "a", "c"]],
    ["move and rename", [original[0], task("b", 0, "c", "renamed"), original[2]], ["a", "c", "b"]],
    ["reuse name and number", [task("x", 0, null, "a"), ...original.slice(1)], ["x", "b", "c"]],
  ])("keeps the correct rows after %s", (_, current, order) => {
    const { rows } = compareVersion(saved, schedule(current));
    expect(flat(current).map(task => task.id)).toEqual(order);
    expect(rows.size).toBe(order.filter(id => id !== "x").length);
    for (const { id } of flat(current)) {
      if (id === "x") expect(rows.has(id)).toBe(false);
      else {
        expect(rows.get(id).saved.id).toBe(id);
        expect(rows.get(id).diffDays).toBe({ a: 1, b: 0, c: -1 }[id]);
      }
    }
  });

  it("supports pre-WBS history without changing imported, merged or current data", () => {
    const version = { id: "old", name: "Old", createdAt: 1, tasks: [
      { id: "a", name: "Former name", ...dates(day(2)) },
      { id: "b", name: "Missing finish", schedStart: day(3) },
      { id: "removed", name: "c", ...dates(day(30)) },
    ] };
    const raw = { schemaVersion: 1, exportedAt: "2026-10-08T00:00:00Z", tasks: original,
      resources: [], sprints: [], versions: [version] };
    const imported = normalizeImportedProject(raw);
    const { data } = prepareProjectImport({ ...raw, versions: [] }, imported.versions);
    const current = schedule(data.tasks);
    const before = structuredClone({ raw, data, current });
    const result = compareVersion(data.versions[0], current);
    expect(result.rows.get("a").diffDays).toBe(5);
    expect(result.rows.get("b")).toBeNull();
    expect(result.rows.has("c")).toBe(false);
    expect(result.rows.has("removed")).toBe(false);
    expect([result.start, result.finish]).toEqual([day(2), day(2)]);
    expect({ raw, data, current }).toEqual(before);
  });

  it("does not use a WBS or name fallback for a missing or ambiguous ID", () => {
    const { rows } = compareVersion({ tasks: [...saved.tasks, saved.tasks[0], { name: "x", wbsNo: "4", ...dates(day(8)) }] },
      schedule([...original, task("x", 3)]));
    expect(rows.get("a")).toBeNull();
    expect(rows.has("x")).toBe(false);
  });

  it("pairs only the same series and original date when order, skips and actual dates change", () => {
    const version = { tasks: [
      { id: "s", ...series(occurrence(7, 9, { skipped: true }), occurrence(6)) },
      { id: "other", ...series(occurrence(6, 5)) },
    ] };
    const current = new Map([
      ["s", series(occurrence(6, 9), occurrence(7, 9))],
      ["other", series(occurrence(6, 8, { skipped: true }))],
    ]);
    const before = structuredClone({ version, current });
    const { rows, start, finish } = compareVersion(version, current);
    const s = rows.get("s");
    expect(s.partial).toBe(false);
    expect(s.occurrences.get(day(6))).toMatchObject({ saved: dates(day(6)), diffDays: 3 });
    expect(s.occurrences.get(day(7))).toMatchObject({ saved: { skipped: true }, diffDays: 0 });
    expect(rows.get("other").occurrences.get(day(6)).diffDays).toBe(3);
    expect([start, finish]).toEqual([day(5), day(9)]);
    expect({ version, current }).toEqual(before);
  });

  it("excludes dates lost to a rule change, including an identical moved start, from bars and aggregate differences", () => {
    const version = { tasks: [{ id: "s", ...series(occurrence(6, 1), occurrence(7), occurrence(9, 20)) }] };
    const current = new Map([["s", series(occurrence(7, 8), occurrence(8, 1))]]);
    const { rows, start, finish } = compareVersion(version, current);
    expect([...rows.get("s").occurrences.keys()]).toEqual([day(7)]);
    expect(rows.get("s")).toMatchObject({ partial: true, diffDays: null });
    expect([start, finish]).toEqual([day(7), day(7)]);
  });

  it.each([
    [series(occurrence(6)), series(occurrence(7, 6))],
    [series(occurrence(6), occurrence(6)), series(occurrence(6))],
    [series(occurrence(6)), series()],
    [series(occurrence(6)), dates(day(6))],
    [dates(day(6)), series(occurrence(6))],
  ])("does not assign unmatched occurrences or report an unchanged finish", (previous, current) => {
    const result = compareVersion({ tasks: [{ id: "s", ...previous }] }, new Map([["s", current]]));
    expect(result.rows.get("s")).toBeNull();
    expect(result.start).toBeNull();
    expect(result.finish).toBeNull();
  });
});
