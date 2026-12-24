// Native options collapse whitespace. Compare what users can actually see,
// while retaining the original strings in the saved history and rename fields.
const keyOf = name => String(name ?? "").trim().replace(/\s+/gu, " ").normalize("NFC");

export function nextVersionName(versions, t) {
  const used = new Set(versions.map(v => keyOf(v.name)));
  let n = versions.length + 1;
  let name = t("versions.defaultName", { n });
  while (used.has(keyOf(name))) name = t("versions.defaultName", { n: ++n });
  return name;
}

/**
 * Keep a single ordering for the comparison menu, history rows, legend and
 * confirmation dialogs. Number the whole list only if ambiguous. This also
 * distinguishes a literal name like "#1 · Review" from a generated label.
 * Row numbers are a display aid, never an identity or a persisted name.
 */
export function versionLabels(versions, t) {
  const keys = new Set(["", keyOf(t("wbs.compare.none"))]);
  const numbered = versions.some(v => {
    const key = keyOf(v.name);
    if (keys.has(key)) return true;
    keys.add(key);
    return false;
  });
  return new Map(versions.map((v, index) => {
    if (!numbered) return [v.id, v.name];
    const name = keyOf(v.name) ? v.name : t("versions.untitled");
    return [v.id, t("versions.rowName", { row: String(index + 1), name })];
  }));
}
