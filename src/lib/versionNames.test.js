import { describe, it, expect } from "vitest";
import { createAppTranslator } from "./i18n.js";
import { nextVersionName, versionLabels } from "./versionNames.js";

for (const locale of ["en", "ja"]) {
  describe("version names in " + locale, () => {
    const t = createAppTranslator(locale);
    const auto = n => t("versions.defaultName", { n });
    const list = names => names.map((name, i) => ({ id: "v" + i, name, createdAt: 100 }));
    it("starts with the usual count and skips surviving and imported names", () => {
      expect(nextVersionName([], t)).toBe(auto(1));
      expect(nextVersionName(list(["Notes", "Review"]), t)).toBe(auto(3));
      expect(nextVersionName(list([auto(2)]), t)).toBe(auto(3));
      expect(nextVersionName(list([auto(4), "  " + auto(3) + " "]), t)).toBe(auto(5));
    });
    it("leaves unique names intact, even if dates are identical", () => {
      expect([...versionLabels(list(["Initial", "Approved"]), t).values()]).toEqual(["Initial", "Approved"]);
    });
    it("distinguishes existing duplicates and literal labels without changing a saved name", () => {
      const history = list(["Review", "Review", "#1 · Review", "   ", t("wbs.compare.none")]);
      const before = JSON.stringify(history);
      const labels = versionLabels(history, t);
      expect(new Set([...labels.values(), t("wbs.compare.none")]).size).toBe(6);
      expect(labels.get("v0")).toContain("Review");
      expect(labels.get("v3")).toContain(t("versions.untitled"));
      expect(JSON.stringify(history)).toBe(before);
    });
    it("handles visually collapsed spaces, Unicode composition and the empty choice", () => {
      for (const names of [["A B", " A  B "], ["é", "e\u0301"], [""], [t("wbs.compare.none")]]) {
        const entries = list(names);
        const labels = versionLabels(entries, t);
        expect(labels.get("v0")).not.toBe(names[0]);
      }
    });
  });
}
