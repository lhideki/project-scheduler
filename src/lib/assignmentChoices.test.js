import { describe, expect, it } from "vitest";
import { createAppTranslator } from "./i18n.js";
import { resourceChoices, sprintChoices } from "./assignmentChoices.js";

const people = names => names.map((name, i) => ({
  id: "r" + i, name, weeklyCapacity: i === 0 ? 0.5 : 0, monthlyCapacity: 10,
}));
const iterations = names => names.map((name, i) => ({
  id: "s" + i, name, startDate: "2027-04-05", endDate: "2027-04-09",
}));

for (const locale of ["ja", "en"]) {
  describe("assignment choices in " + locale, () => {
    const t = createAppTranslator(locale);

    it("retains exact unique names, including whitespace, when adjacent names are duplicated", () => {
      const data = people(["Review", " Review  ", "  Planning  "]);
      const before = structuredClone(data);
      const labels = resourceChoices(data, t);
      expect(labels.get("r0").label).toContain("0.5");
      expect(labels.get("r1").label).toContain(t("assignment.noWeek"));
      expect(labels.get("r2")).toEqual({ short: "  Planning  ", label: "  Planning  " });
      expect(data).toEqual(before);
    });

    it("distinguishes blank names, literal numbered text and placeholders from real options", () => {
      const missing = t("wbs.missingAssignment", { id: "old" });
      const unassigned = t("taskDetail.unassigned");
      const data = people(["A", "A", "#1 · A", " ", "—", missing, unassigned]);
      const labels = resourceChoices(data, t);
      for (const field of ["label", "short"]) {
        const values = [...labels.values()].map(choice => choice[field]);
        expect(new Set([...values, "", "—", missing, unassigned]).size).toBe(data.length + 4);
      }
      expect(labels.get("r3").short).toContain(t("assignment.unnamed"));
    });

    it("includes years even when names, month and day match, and tolerates an uncommitted empty date", () => {
      const data = iterations(["Build  A", "Build A", "é", "e\u0301", "Other"]);
      data[1] = { ...data[1], startDate: "2028-04-05", endDate: "2028-04-09" };
      data[2].endDate = "";
      const labels = sprintChoices(data, t);
      expect(labels.get("s0").detail).toContain("2027-04-05");
      expect(labels.get("s1").detail).toContain("2028-04-09");
      expect(labels.get("s2").detail).toContain("—");
      expect(labels.get("s3").short).toContain("#4");
      expect(labels.get("s4").label).toBe("Other");
    });

    it("uses the list order even when all names and dates match", () => {
      const data = iterations(["Build", "Build"]).reverse();
      const labels = sprintChoices(data, t);
      expect(labels.get("s1").short).toContain("#1");
      expect(labels.get("s0").short).toContain("#2");
      expect(labels.get("s1").label).not.toBe(labels.get("s0").label);
    });
  });
}
