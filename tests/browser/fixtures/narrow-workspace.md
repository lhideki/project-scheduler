# Narrow workspace visual reference

`narrow-workspace.html.gz` is the unmodified single-file build of the
narrow workspace change based on `2ea9105b7664e47fcb8f4efbac190b758b8a647c`.
It contains the normal app and sample projects. The SHA-256 of the
1,042,535-byte decompressed HTML is

`22ab521a2459e8a53b0b3b1f289d74f486a501fb83e23ba4c4f1e9eaf3fb1619`

## Scope and review

The 390×844 layout now keeps six tabs in view and caps the visible WBS at
the divider. The WBS columns keep their original widths. Users can scroll
the table or move the divider. The sprint, calendar and version tables also
scroll independently. Real horizontal overflow gets a hint and a keyboard
stop. Preventing document overflow brings modal actions back into view.

Before recording this reference, all 12 desktop comparisons passed against
their existing references. All 12 mobile comparisons detected the intended
layout change. Each old and new mobile screenshot was reviewed locally.
Examples include an off-screen Calendar tab and a delete confirmation with
both actions outside the viewport. Check those actions again on the actual
CI screenshots before acceptance. This change's PR records the inspection.

The 12 desktop cases still use the original v3 and Issue #60 builds. The
12 mobile cases compare the live current HTML to this fixed reference.
The control uses the same selected reference. All cases retain the original
geometry, computed style, dimension, offline, error and zero non-AA pixel
checks. No tolerance, mask or automatic reference update is used. A separate
real rendering of the historical v3 or Issue #60 mobile page is also attached
as `narrow-mobile-*-previous-57.png` or `narrow-mobile-*-previous-60.png`
for reviewers. The historical pages are useful for inspecting the change.
They do not decide the new mobile layout's pixel equality.

Review the CI report alongside `narrow-workspace.pw.js` and
`table-editing.pw.js`. They exercise tapping, dialog dismissal, keyboard
and pointer resizing, rotation, scrolling to actions, cancelling a
destructive operation and preserving saved edits after reload. Equal
screenshots alone cannot establish those behaviors.

## Integrity

Check the artifact locally with `gzip -dc tests/browser/fixtures/narrow-workspace.html.gz | sha256sum`.
The original build used `npm run build` followed by deterministic
`gzip -n -9`. Never overwrite this fixture to accept an unexplained
difference. Intentional future layout work requires a separate review.
