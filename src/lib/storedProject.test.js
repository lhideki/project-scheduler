import { describe, expect, it } from "vitest";
import { normalizeReloadBackup, normalizeStoredProject, restoreStoredProject } from "./storedProject.js";
import { makeCalendar } from "./calendar.js";

describe("stored projects", () => {
  it("restores a deliberately empty plan with all settings", () => {
    const project = { tasks: [], resources: [{ id: "r1", name: "Test", weeklyCapacity: 4, monthlyCapacity: 16 }], sprints: [{ id: "s1", name: "Sprint", order: 0, startDate: "2026-10-01", endDate: "2026-10-09" }], levelingOn: true, calendarExceptions: [{ date: "2026-10-06", type: "holiday" }] };
    const result = normalizeStoredProject(project, []);
    expect(result).toMatchObject(project);
    expect(result.versions).toEqual([]);
  });
  it("preserves defaults for old local storage and migrates sprintId", () => {
    const result = normalizeStoredProject({ tasks: [{ id: "t", name: "Task", parentId: null, order: 0, sprintId: "old" }] }, []);
    expect(result.tasks[0].sprintIds).toEqual(["old"]);
    expect(result).toMatchObject({ sprints: [], resources: [], levelingOn: false, calendarExceptions: [] });
  });
  it.each([
    { startDate: "", endDate: "2026-10-09" },
    { startDate: "2026-10-12", endDate: "2026-10-09" },
  ])("restores UI-editable sprint dates and negative capacity, including raw versions: %j", dates => {
    const resources = [{ id: "r", name: "Resource", weeklyCapacity: -1, monthlyCapacity: -2 }];
    const sprints = [{ id: "s", name: "Sprint", order: 0, ...dates }];
    const version = { id: "v", name: "Editing snapshot", createdAt: 1, tasks: [], rawTasks: [], rawResources: resources, rawSprints: sprints, hasFullSnapshot: true };
    const restored = normalizeStoredProject({ tasks: [], resources, sprints }, [version]);
    expect(restored.resources).toEqual(resources);
    expect(restored.sprints).toEqual(sprints);
    expect(restored.versions[0].rawResources).toEqual(resources);
    expect(restored.versions[0].rawSprints).toEqual(sprints);
  });
  it("does not relax malformed date strings, null capacities or malformed snapshot objects", () => {
    const resource = { id: "r", name: "R", weeklyCapacity: null, monthlyCapacity: 1 };
    expect(() => normalizeStoredProject({ tasks: [], resources: [resource] }, [])).toThrow("invalid_project_json");
    const sprint = { id: "s", name: "S", order: 0, startDate: "2026-02-30", endDate: "2026-10-09" };
    expect(() => normalizeStoredProject({ tasks: [], sprints: [sprint] }, [])).toThrow("invalid_project_json");
  });
  it("restores cleared calendar dates in the plan and raw snapshots without applying them", () => {
    const calendarExceptions = [{ date: "", type: "holiday", name: "Editing holiday" }];
    const version = { id: "v", name: "Editing snapshot", createdAt: 1, tasks: [], rawTasks: [], rawResources: [], rawSprints: [], rawCalendarExceptions: calendarExceptions, hasFullSnapshot: true };
    const restored = normalizeStoredProject({ tasks: [], calendarExceptions }, [version]);
    expect(restored.calendarExceptions).toEqual(calendarExceptions);
    expect(restored.versions[0].rawCalendarExceptions).toEqual(calendarExceptions);
    const cal = makeCalendar(new Map(), restored.calendarExceptions);
    expect(cal.exceptions).toEqual([]);
    expect(cal.isWorkdayStr("2026-10-07")).toBe(true);
  });
  it.each([undefined, null, 0, " ", "2026-02-30", "not a date"])("still rejects malformed calendar date %j in local plans and snapshots", date => {
    const calendarExceptions = [{ date, type: "holiday" }];
    expect(() => normalizeStoredProject({ tasks: [], calendarExceptions }, [])).toThrow("invalid_project_json");
    const version = { id: "v", name: "Snapshot", createdAt: 1, tasks: [], rawCalendarExceptions: calendarExceptions };
    expect(() => normalizeStoredProject({ tasks: [] }, [version])).toThrow("invalid_project_json");
  });
  it("does not silently replace malformed saved fields with defaults", () => {
    expect(() => normalizeStoredProject({ tasks: [null], resources: [] }, [])).toThrow("invalid_project_json");
    expect(() => normalizeStoredProject({ tasks: [], resources: "wrong" }, [])).toThrow("invalid_project_json");
  });
});

describe("download-only reload backups", () => {
  const task = { id: "t", name: "Legacy task", parentId: null, order: 0, sprintId: "later", startDate: "2027-04-01" };
  const project = {
    projectName: "Before reload", tasks: [task], resources: [], levelingOn: false,
    sprints: [{ id: "later", name: "Later", order: 0, startDate: "2027-04-12", endDate: "2027-04-16" }],
    calendarExceptions: [{ date: "", type: "holiday" }],
  };

  it("preserves raw edits and unfinished fields while browser restoration still migrates", () => {
    const copy = normalizeReloadBackup(project, []);
    expect(copy).toMatchObject({ ...project, schemaVersion: 1, versions: [] });
    expect(copy.tasks).toEqual([task]);
    expect(copy.tasks[0]).not.toBe(task);
    expect(normalizeStoredProject(project, []).tasks[0].sprintIds).toEqual(["later"]);
  });

  it("rejects incomplete or malformed copies instead of filling missing collections", () => {
    expect(() => normalizeReloadBackup({ ...project, tasks: [null] }, [])).toThrow("invalid_project_json");
    expect(() => normalizeReloadBackup({ ...project, resources: undefined }, [])).toThrow("invalid_project_json");
    expect(() => normalizeReloadBackup(project, [null])).toThrow("invalid_project_json");
  });
});

describe("recovering a stored plan and its versions", () => {
  const loaded = value => ({ status: "loaded", value });
  const missing = { status: "missing" };
  const failed = { status: "failed" };
  const seed = { tasks: [{ id: "example", name: "Sample", parentId: null, order: 0 }], resources: [] };
  const project = { tasks: [], projectName: "Empty" };
  const versions = [{ id: "v", name: "Snapshot", createdAt: 1, tasks: [] }];

  it.each([missing, loaded([])])("keeps the sample only for a fresh start with %j", history => {
    const result = restoreStoredProject(missing, history, seed);
    expect(result.recovery).toBeNull();
    expect(result.data.tasks).toEqual(seed.tasks);
  });

  it("uses sample resources only when opening the actual sample", () => {
    const demo = { ...seed, resources: [{ id: "demo", name: "Example", weeklyCapacity: 5, monthlyCapacity: 20 }] };
    expect(restoreStoredProject(missing, missing, demo).data.resources).toEqual(demo.resources);
    const task = { id: "local", name: "Local", parentId: null, order: 0, assigneeId: "former" };
    for (const tasks of [[], [task]]) {
      const old = { tasks };
      const result = restoreStoredProject(loaded(old), loaded(versions), demo);
      expect(result.recovery).toBeNull();
      expect(result.data.resources).toEqual([]);
      expect(result.data.versions[0].id).toBe(versions[0].id);
      if (tasks.length) expect(result.data.tasks[0].assigneeId).toBe("former");
      expect(old).not.toHaveProperty("resources");
      const recovery = restoreStoredProject(loaded(old), failed, demo);
      expect(recovery.recovery).toBe("planOnly");
      expect(recovery.data.resources).toEqual([]);
    }
    const malformed = restoreStoredProject(loaded({ tasks: [], resources: null }), loaded(versions), demo);
    expect(malformed.recovery).toBe("historyOnly");
  });

  it("accepts an empty legacy plan with no history key", () => {
    expect(restoreStoredProject(loaded(project), missing, seed)).toMatchObject({
      data: { ...project, versions: [] }, recovery: null,
    });
  });

  it.each([missing, failed, loaded(null), loaded({ tasks: [null] })])("keeps history without borrowing sample data for %j", plan => {
    const result = restoreStoredProject(plan, loaded(versions), seed);
    expect(result.recovery).toBe("historyOnly");
    expect(result.data).toMatchObject({ tasks: [], resources: [], sprints: [], versions });
  });

  it.each([failed, loaded(null), loaded([{ ...versions[0], tasks: [null] }])])("keeps the plan when history is invalid: %j", history => {
    expect(restoreStoredProject(loaded(project), history, seed)).toMatchObject({
      data: { ...project, versions: [] }, recovery: "planOnly",
    });
  });

  it("preserves diagnostics for both invalid collections without showing the sample", () => {
    const result = restoreStoredProject(loaded({ tasks: [null] }), loaded([null]), seed);
    expect(result.recovery).toBe("noData");
    expect(result.issues.map(issue => issue.path)).toEqual(expect.arrayContaining(["tasks[0]", "versions[0]"]));
    expect(result.data).toMatchObject({ tasks: [], versions: [], resources: [] });
  });
});
