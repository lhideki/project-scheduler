# Version comparison with saved task dates

This reference applies only to the versions-comparison scenario, at 1600×1000 and 390×844. The rest of the visual suite keeps its existing references. The original images are still attached for manual review. Pixelmatch, geometry checks and the style allowlists are unchanged.

## Review

The chart labels now disclose each task’s saved dates and names. Each button has a disclosure marker, indigo text, a white background and keyboard focus styling. Sticky labels remain in view during horizontal scrolling. The chart rows span the available width so an open panel can use that space.

The first run against the original desktop and mobile layouts failed as expected. Reviewing both full screenshots and zero-threshold differences showed 27,491 changed pixels in the 220 px label column on each viewport. Four more desktop pixels changed at the lower right border of the wider rows. The date bars, legend, version table and application header were unchanged. The test in `undo-restore.pw.js` also verifies keyboard access, duplicate version names, narrow scrolling, saved and missing dates, skipped occurrences and a read-only comparison.

## Integrity

The reference is the standalone build at commit `1ebab9edbd18af61594cdcc7528e9b03b32b7491` in PR #161. Its 1,065,461 decompressed bytes have SHA-256 `15e2b8e93f616c15ec13ad1ac412bd0ff0cd21d19753a007d27bd7ec97474bb3`. It contains the normal built-in example data. The test loads its own synthetic plan.

```sh
git show 1ebab9edbd18af61594cdcc7528e9b03b32b7491:project_scheduler.html | gzip -n -9 > tests/browser/fixtures/saved-task-dates.html.gz
gzip -dc tests/browser/fixtures/saved-task-dates.html.gz | sha256sum
```

Do not replace this fixture to accept future differences. Review any intentional layout change separately and keep the earlier evidence.
