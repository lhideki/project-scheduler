// Native select text and inline labels collapse whitespace. Make the same
// distinction across WBS, Details and workload without touching IDs or names.
const keyOf = name => String(name ?? "").trim().replace(/\s+/gu, " ").normalize("NFC");

function labelChoices(items, t, reserved, describe) {
  const counts = new Map(reserved.map(name => [keyOf(name), 1]));
  const keys = items.map(item => keyOf(item.name));
  for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  const [start, end] = t("wbs.missingAssignment", { id: "{id}" }).split("{id}");
  const ambiguous = keys.map(key => counts.get(key) > 1 ||
    (key.startsWith(start) && key.endsWith(end)));
  // A saved name may itself be of the form "#1 · Name". In an ambiguous
  // list, number literal lookalikes as well, so no generated label collides.
  const numbered = ambiguous.some(Boolean);
  return new Map(items.map((item, i) => {
    if (!ambiguous[i] && !(numbered && /^#\d+ · /u.test(keys[i]))) {
      return [item.id, { short: item.name, label: item.name }];
    }
    const name = keys[i] ? item.name : t("assignment.unnamed");
    const short = t("assignment.numbered", { n: String(i + 1), name });
    const detail = describe(item);
    return [item.id, { short, detail, label: t("assignment.option", { name: short, detail }) }];
  }));
}

export function resourceChoices(resources, t) {
  return labelChoices(resources, t, ["", "—", t("taskDetail.unassigned")], r => {
    const week = r.weeklyCapacity === 0 ? t("assignment.noWeek") : t("assignment.week", { n: String(r.weeklyCapacity) });
    const month = r.monthlyCapacity === 0 ? t("assignment.noMonth") : t("assignment.month", { n: String(r.monthlyCapacity) });
    return t("assignment.capacity", { week, month });
  });
}

export function sprintChoices(sprints, t) {
  // Include the year. A partially edited date can be empty in local storage.
  return labelChoices(sprints, t, ["", "—"], sp =>
    t("assignment.period", { start: sp.startDate || "—", end: sp.endDate || "—" }));
}
