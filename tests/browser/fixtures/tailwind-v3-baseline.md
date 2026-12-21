# Tailwind v3 visual baseline

`tailwind-v3-e029cc66.html.gz` is an unmodified, gzip-compressed copy of
`project_scheduler.html` from commit
`e029cc66e2e806e01c040780ebc7e70c5b360384`.

SHA-256 of the decompressed HTML:
`da7be2493ba179390844ecfce414b46b6587a901b2d7400d7014c64944bbbe7c`

The browser regression verifies that checksum before rendering. The fixture
contains its original bundled JavaScript and compiled Tailwind v3 CSS. It does
not require a historical checkout, npm install, CDN, or network access at test
time. Do not regenerate it from the candidate app or update it to make a visual
failure pass.

Reproduction, from a checkout containing the source commit:

```sh
git show e029cc66e2e806e01c040780ebc7e70c5b360384:project_scheduler.html \
  | gzip -n -9 > tests/browser/fixtures/tailwind-v3-e029cc66.html.gz
```

The tests render both versions in the same Chromium build with identical
synthetic project data, UTC clock, installed fonts, locale, device scale and
viewport. They save actual before/after screenshots, an exact RGBA pixel-diff
image, and detailed geometry/computed-style reports into the normal Playwright
evidence artifact. The gate requires zero non-antialiased changed pixels with
Pixelmatch's `threshold: 0, includeAA: false`. Exact raw RGBA counts and diff
images are retained alongside the separate non-AA comparison and diff image.
There are no image masks, color-distance tolerances, allowed changed-pixel
budgets, replacement fonts, CSS overrides, or auto-updating reference screenshots.
Carets are hidden and
CSS animations are completed using Playwright's standard screenshot options;
JavaScript animations must settle before capture.

For direct children of a `space-y-*` container, the style comparison measures
the exact rendered sibling gaps and all child/container rectangles instead of
comparing top-versus-bottom margin placement. Tailwind v3 and v4 assign those
margins to different siblings. The original computed margins remain in each
report's diagnostics. Geometry, color and radius checks include the outer logo
box, as well as its SVG icon, to guard against rounded-edge styling changes.

When any candidate pixels differ, the test also opens an independent context
with the identical immutable v3 HTML and replays the same scenario. Its separate
control screenshot, v3-to-v3 and control-to-candidate pixel reports, coordinate
samples, and diff images help distinguish rendering variance from a migration
change. Control results never relax the candidate's zero-non-AA-pixel assertion.

The style gate is the explicit properties/colors allowlist in computedEvidence,
not every possible computed CSS property. Box shadows, background images and
raw color serialization are diagnostic-only; their rendered effects are checked
by the separately documented zero-non-AA-pixel gate.

## Intentional UI updates after the migration

Issue #60 adds a recurring-task section to task details. The two detail scenarios
therefore use the separate [recurring-task detail reference](recurrence-detail-issue60.md)
and are named recurring-task detail visual regressions. The remaining 22 scenarios
still compare **live current HTML** against this unchanged v3 fixture. Every
scenario retains the original strict gates; no visual comparison is frozen to a
pair of historical builds or skipped when a candidate differs.

The confirmation panel now has a dialog role. Only for the panel labelled by
`confirmation-message`, the comparison keeps the original visible text key
(including both buttons). Its geometry, styles and pixel checks remain unchanged.

Element identity labels omit only text inside SVG `title`/`desc` nodes, including
when collecting ancestor labels. These are non-rendered accessibility metadata;
adding keyboard-accessible dependency descriptions must not change a visual
element's identity. All geometry, style, color and pixel assertions remain intact.

Issue #68 changes the accessible label of the baseline selector to describe task
ID matching. The comparison maps only the two exact historical selector labels
to their respective English and Japanese replacements. Reports retain the
original keys. This leaves the element index, every other label, rendered
text, geometry, style and pixel checks intact.
