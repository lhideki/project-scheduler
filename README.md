<!-- This file is generated from README.en.md by `npm run build:readme`. Edit README.en.md instead. -->

[Default](README.md) | [English](README.en.md) | [日本語](README.ja.md)

# Project Scheduler

> A local-first, single-file project scheduling simulator with WBS/Gantt planning, CPM, resource leveling, fixed milestones, sprints, and AI-assisted replanning.

Project Scheduler helps you test project plans against dependencies, milestones, sprint windows, and resource capacity. It runs entirely in your browser from a single HTML file, with no server or account required.

[Live Demo](https://lhideki.github.io/project-scheduler/) | [Downloadable HTML](project_scheduler.html) | [Feature Overview](https://www.inoue-kobo.com/webservice/project-scheduler-en/) | [Hands-on Tutorial (Japanese)](https://www.inoue-kobo.com/webservice/tutorial-project-scheduler/) | [JSON Format](docs/json-format.md)

![WBS and Gantt view](docs/images/en/wbs-gantt.png)

## Intro video (76 seconds)

https://github.com/user-attachments/assets/fd70a613-9e62-4203-bf5f-693c0b4662b5

A narrated tour of auto-scheduling, deadline checks and the critical path, resource leveling, version comparison, shareable HTML, and the Skill for AI agents ([Japanese version](https://github.com/user-attachments/assets/58b1fbd3-8978-463e-85b8-02a540855d73) · [MP4 file](docs/videos/project-scheduler-intro-en.mp4)).

## What it is for

Project Scheduler is a planning simulator, not a replacement for collaborative tools such as Jira or Backlog. Use it before entering tasks into those systems, or when a plan changes and you need to explore the impact of dependencies, fixed dates, and resource conflicts.

- Change estimates or dependencies and recalculate downstream dates.
- Identify critical tasks by viewing the critical path and float.
- Resolve overlapping assignments against weekly and monthly resource capacity.
- Keep planning data in your browser instead of sending it to an external service.

## Try it in 3 minutes

1. Open the [Live Demo](https://lhideki.github.io/project-scheduler/).
2. In the sample WBS, change the effort for `基本設計` (Basic Design) from `6` to `10`.
3. Select `Run auto-scheduling` in the upper-right corner.
4. Check how the downstream dates, projected completion date, and critical path change.

Use a current browser: Safari 16.4+, Chrome/Edge 111+, or Firefox 128+ (the minimum versions required by Tailwind CSS 4). Older browsers are not supported.

No build or installation is required. For offline use, open [project_scheduler.html](project_scheduler.html), select `Download raw file` on GitHub, and open the downloaded file in your browser.

To move a plan between devices, or between the Live Demo and the downloaded HTML, export it as JSON from the header and import it in the other environment.

### Live Demo languages

The Live Demo is published in three variants:

| Page | URL | Interface language |
| --- | --- | --- |
| Default | https://lhideki.github.io/project-scheduler/ | Your saved choice, otherwise your browser's language |
| English | https://lhideki.github.io/project-scheduler/en/ | Always opens in English |
| Japanese | https://lhideki.github.io/project-scheduler/ja/ | Always opens in Japanese |

The English and Japanese pages open in their own language even if you chose another language earlier. If you switch the language from the header on one of those pages, the address changes to the page for the new language, so reloading or bookmarking keeps your choice.

All three pages are served from the same site, so they share the plan saved in your browser. Switching between them shows the same project in a different language.

## Features

- Edit a WBS as an outline and view its Gantt chart against a working-day calendar that accounts for weekends and Japanese public holidays.
- To reveal the chart on a narrow screen, drag the divider at the right of the WBS to the left. With the divider focused, use the arrow keys to resize, `Home` to expand the chart, or `End` to expand the WBS. Press `Enter` or double-click to fit the columns again. Scroll sideways within the Sprints, Calendar and Versions tables to reach all fields and actions.
- Navigate cells with the arrow keys, copy and paste individual cells or rows, and undo or redo task edits. Continuous input is one Undo step when committed with Enter or a focus change; editing the same cell again creates a separate step.
- When you switch views and return to WBS in the same plan, copied cells and rows keep their original predecessor, assignee and sprint references. If the clipboard supports only text, use the WBS Paste button to keep those references. Copy again after loading another plan.
- Add company holidays or extra working days in the `Calendar` tab to override weekends and public holidays.
- Zoom the Gantt chart from days to weeks and months, hatch non-working days inside task bars, draw a progress line (inazuma line) against a chosen status date, and hover over or focus a bar to see its details in a tooltip.
- “Today” follows UTC. At midnight UTC, an open tab updates the default status date and the scheduling fallback for plans without any start dates. A manually selected status date stays fixed. Shared HTML keeps the export date as its scheduling fallback.
- Model all four dependency types (FS, SS, FF, and SF) with lead and lag offsets.
- Calculate and visualize float and the critical path with the Critical Path Method (CPM).
- Switch milestones between flexible mode, scheduled forward from dependencies, and fixed mode, scheduled backward from a due date.
- Automatically level resources against weekly and monthly capacity limits. Work is allocated day by day from the earliest date with free capacity, so a task's duration stretches over the days its assignee is at capacity. Those unallocated days are hatched in the Gantt chart, and the tooltip explains why.
- Check each assignee's weekly workload against their capacity in the `Resources` tab.
- Define sprints with start dates, end dates, and themes, and assign multiple sprints to a task.
- Flag conflicts between sprint windows and calculated task dates.
- Keep invalid dependency edits in the input with an explanation; the saved dependencies stay unchanged until the full input is valid. After auto-scheduling, review the changed-task count and any remaining constraints from a persistent result panel.
- Flag dependency problems in the WBS table and Gantt chart: circular dependencies (including cycles through groups), start dates that break a dependency, fixed milestones pushed past their due date, and links to deleted tasks.
- If a task depends on a group that contains it, the WBS and CLI warn that the scheduler ignores that link. Check the hierarchy or choose a different predecessor. The link stays in the plan.
- Inspect dependencies in a network (PERT) view.
- Copy the calculated schedule as a Mermaid Gantt chart, or copy the visible part of the Gantt chart as a PNG image. PNG includes a compact task-name list with hierarchy, aligned with the current scroll position, collapsed groups, and version comparison. The list is 180–280 px wide; names wrap onto at most two lines within the existing row height, with an ellipsis for overflow and a depth number for very deep nesting. Editing columns and the new-task row are omitted. Clipboard and download fallback use the same image without changing the plan.
- Save snapshots, compare multiple versions on a Gantt-style timeline, and restore an earlier state, including its saved resource-leveling setting. Restoring clears task Undo/Redo history. Older full snapshots without that setting retain the current toggle, so recalculated dates may differ from the saved comparison.
- Export and import the complete project, including tasks, resources, sprints, calendar overrides, the resource leveling setting, and version history, as JSON.
- Switch the interface between English and Japanese from the header. The first visit follows your browser's language, and your choice is remembered in the browser (it is not saved in the project JSON). The Live Demo also has English and Japanese pages that always open in that language. See [Live Demo languages](#live-demo-languages). Sample data and Japanese public holiday names stay in Japanese.
- Export a shared HTML file that embeds the current plan. See [Share a snapshot as HTML](#share-a-snapshot-as-html).
- Use the included Claude Code Skill to let an AI agent adjust an exported plan directly. See [AI-assisted replanning](#ai-assisted-replanning).

<details>
<summary>See more screens</summary>

### Version comparison

Automatic names skip existing versions. If the list includes a blank name, repeated names, or the label for no comparison, the app shows `#1`, `#2`, and so on in list order. Match the number to the Versions table before comparing, restoring or deleting. These numbers can change as rows are added or removed. Saved names and IDs stay intact.

Compare snapshots of the **same project**. Both the WBS/Gantt baseline (including PNG) and the Versions tab match tasks by ID. Moving or renaming a task keeps its history. A matching WBS number or name alone is insufficient. A snapshot without WBS numbers can still supply dates for matching IDs.

Recurring tasks use the series ID and original occurrence date, even after a move or skip. If only some dates match, the WBS shows the number of matches and omits the whole-series difference. Hover over or focus on a current occurrence to see its own comparison. An unmatched row shows **No match in baseline**.

Ordinary JSON imports retain local-only versions. If a version ID matches, the copy in the file replaces the local one. The confirmation shows how many versions will be kept or replaced, and warns when a restorable version would become comparison-only. To keep the original, cancel and export a full JSON backup first.

Full exports include the retained versions. Different projects can reuse IDs, so choose a snapshot from the same plan. The app cannot infer which project a version came from.

![Version comparison](docs/images/en/compare-version.png)

### Network view

![Network view](docs/images/en/network.png)

### Choosing between identical names

If assignees or sprints have the same name, the WBS and task details show their row numbers in Resources or Sprints. Check the weekly and monthly limits or the sprint dates before choosing. The same details appear before you confirm deletion of a duplicate name. Blank names and names that look like an empty or missing choice also get a number. The numbers can change when rows are removed. Saved names and IDs stay intact. Use IDs for plain-text pastes when names are ambiguous.

### Sprint definition

![Sprint definition](docs/images/en/define-sprint.png)

</details>

## Project name

Click the name in the header to set or change it, then apply or cancel the edit (Enter/Escape also work). The header and browser tab show the name. Blank names display “Untitled project” in the selected language; that translated label is not stored.

Names are kept in browser storage, JSON, linked JSON, shareable HTML, and the CLI's proposed JSON, including projects with no tasks. Restoring a schedule version keeps the current project name. Changing a name does not rename existing files, change the `schedule` association or storage location, or create a separate project slot. Duplicate names are allowed.

New downloads use the applied project name as their default filename: `Project Name_YYYY-MM-DD.json`, `Project Name-share_YYYY-MM-DD.html`, and `Project Name-gantt_YYYY-MM-DD.png` (when PNG clipboard copying is unavailable or fails). Forbidden filename characters are replaced, control characters are removed, and long names are shortened without changing the stored name. Blank or unusable names keep the previous defaults (`project-scheduler_…`, `project-scheduler-share_…`, and `gantt_…`). You can still change the suggested name in the browser’s save dialog when enabled.

Existing nameless `schemaVersion: 1` files remain readable. Use updated HTML and CLI versions together: older versions discard the new `projectName` field on re-export, and their schema rejects it. See [import validation and compatibility](docs/import-validation.md).

## Data storage

When opened in a regular browser, the app automatically saves changes to that browser's `localStorage` after about 0.8 seconds. Data stays in that browser and on that device; it is not synchronized automatically with other browsers or devices.

If you hide the tab or leave the page with unsaved edits, the app starts any pending save immediately. Your browser may ask before leaving if saving is still in progress or has failed. Stay on the page until you see **Saved in this browser** or back up the plan as JSON. Closing the browser forcibly can still interrupt saving.

On supported browsers, the app can retry a save when you confirm a reload while it is waiting for a Web Lock, or after a write failed and the first item could not be rolled back. It temporarily stages the exact stored values and the complete edit in the tab's `sessionStorage`. If that copy exceeds the quota, the app tries again with a single copy of any unchanged plan or history, including the previous snapshots when saving a new version. It retries on the same page in the same tab only if it can confirm within 30 seconds that neither saved item changed. The next normal plan load removes the temporary copy. If another tab saved first, its data takes priority. If the saved data cannot be restored, automatic saving stays paused even when you confirmed a replacement before reloading. If saving failed without leaving a partial write, or saving was paused after a conflict or restore error, the app can keep the unsaved edit in the same tab for download only. It does not apply that copy to the plan or retry saving it. When the edits from before the reload are available, use the notice to download those edits and their history separately as JSON with `-before-reload` in the filename. The ordinary export still uses the current plan. If both saved items are missing, the sample appears with this notice and stays unsaved until you start editing. Back up the interrupted edit before dismissing the notice or leaving the page. Navigating away or closing the tab does not create a copy. Recovery requires the browser to identify a reload through `pageswap` and enough free session storage. Linked JSON and shared HTML are excluded.

Private browsing or clearing site data may delete the saved plan. Export important plans to JSON regularly as a backup.

Edit a browser-saved plan in one tab at a time. Where Web Locks are available, tabs running this version take turns reading and saving the plan and its history together. If the app detects that another tab has changed the saved plan or its version history, it pauses automatic saving in the older tab. Use **Back up as JSON** there before reloading, then check the saved plan. The app does not merge the two copies.

If saving one item fails and the other cannot be restored, the plan and history may come from different saves. Keep the original tab open, choose **Back up as JSON**, then **Retry saving**. In supported browsers, new tabs using the same storage pause loading while the original tab reports this problem. Choose **Reload this page** in the new tab once saving succeeds. This protection ends when the original tab closes and does not apply to older versions.

When you open the HTML file directly, browser storage can vary between tabs and even across reloads. If neither a plan nor its history is present, the sample is shown without saving it. On supported browsers, if both disappear on a reload immediately after the file showed a saved plan, the app pauses before showing the sample. **Reload this page** first. The check only uses the current navigation entry ID and time in this tab’s session storage, valid for 30 seconds. It cannot recover deleted data. Editing the sample, importing a plan, or saving a version starts automatic saving. If you expected to see an existing plan, check your other tab before editing. Where available, the app sends a local change notice to other tabs of the same file. The notice contains no project data. Use one tab and export important changes to JSON before closing it.

The status below the header shows **Unsaved changes**, **Saved in this browser**, or **Could not save**. A saved status means both the latest plan and version history were written successfully. If a write fails, your edits stay on screen: use **Back up as JSON** before closing, or **Retry saving**. A newly added version is initially kept on screen and uses the same save status. Linked JSON and shared HTML explicitly show that automatic saving is off.

Saved projects with no tasks are restored together with their resources, sprints, calendar overrides, and leveling setting. If saved data cannot be read or validated, automatic saving pauses. The app shows whichever part it could validate, so you can back it up as JSON. If only version history remains, the current plan starts empty. Open **Versions** to check for a restorable snapshot. Confirm **Retry saving** only when you are ready to replace both saved items with what is on screen.

JSON imports validate the complete plan and version snapshots before asking to replace the current plan. Syntax errors and invalid fields are shown separately, with field paths to help correct the JSON. Failed or cancelled imports leave the current plan and history unchanged. See [Import validation and compatibility](docs/import-validation.md).

When a task has only the legacy `sprintId` field, ordinary JSON imports, linked JSON and the CLI ignore that assignment when scheduling. Restoring a browser copy or a saved version, or opening a shareable HTML file, can activate the assignment and change dates. If you see this warning, select the intended sprint in WBS and export again, or keep the original file and replace `"sprintId": "s1"` with `"sprintIds": ["s1"]` in a copy. An existing `sprintIds` array takes precedence, including an empty array.

If a field such as a calendar date is still blank, the browser may save the draft even though a file containing it cannot be reopened. **Export JSON** still keeps all edits and versions for recovery. If a warning appears, correct the listed fields and export again before relying on the file. The app stops a shared HTML export that would fail to open.

Standard JSON and shareable HTML exports include saved versions. A version kept from an earlier import can contain task names and notes from a different project. The Export menu shows how many versions will be included.

When you have saved versions, choose **JSON without history** or **HTML without history** to share just the current plan. The new file has `-current` before the date. Your saved versions stay in the browser. Check the current notes and assignee names before sharing, as these remain in the file.

If a saved version contains an unfinished edit such as a blank calendar date, keep the full JSON backup. When the current plan and some of the versions can be imported, the warning lists the versions that would be left out of a separate copy. Choose **Export JSON with importable versions** to download that copy with `-compatible` before the date. It can include older project data and comparison-only versions. The original backup and the history in your browser stay intact.

## Share a snapshot as HTML

Select `Export shareable HTML` from the `Export` menu to download a self-contained HTML file with the current plan embedded. Anyone can open it in a browser without the JSON file. It shows the plan as it was when you exported it.

The shared HTML opens in the recipient's language, like the downloadable HTML, even if you exported it from the English or Japanese page of the Live Demo. It does not save changes to `localStorage`. You can still edit the plan after opening it, but reloading the page restores the exported state. To keep your changes, export them as JSON.

## Link a JSON file from a synced folder

You can link a JSON file synchronized by a desktop client such as Dropbox, Google Drive, or OneDrive by adding a `schedule` query parameter to the URL. The query value does not grant access to a local path. It is only a key that the browser uses to identify a file you explicitly select.

```text
project_scheduler.html?schedule=project-a
```

1. Use a distinct key such as `project-a` for each plan. Keep using the same key to reopen an existing link. Avoid putting local paths in URLs because they can appear in access logs.
2. On the first visit, select `Select JSON` and choose the local file associated with that query.
3. In browsers that support the File System Access API, the app stores the file association in IndexedDB. It can reopen the file on later visits while permission remains available.
4. Select `Reload latest` to reopen the synchronized file after it changes.

**Export your edits as JSON before reloading or switching files.** After you edit the plan or its versions, the app asks before replacing them on **Reload latest** or when you select another valid JSON. Cancel and export JSON to keep the changes. Canceling a switch also keeps the previous file association. Edits to a linked plan are not automatically saved to `localStorage`. If you edit the plan while a linked file is opening, the app cancels the pending load and keeps your edits. Selecting a new JSON also supersedes a pending read. Browsers without the File System Access API ask you to select the file on each visit.

If the file cannot be read, check that it is available locally and choose `Select JSON again`. If prompted for access, check the filename before choosing `Allow access` or `Select another JSON`. A failed read, denied permission, or invalid JSON leaves the current plan and the last saved link intact.

If the app cannot save the link, you can still view the selected JSON, but reopening the URL may load the previous file. If you see this warning, export your edits as JSON before selecting the file again.

## AI-assisted replanning

The repository includes the `schedule-adjust` Skill for Claude Code. It reads and writes exported Project Scheduler JSON (`schemaVersion: 1`), so you can ask an AI agent to handle requests such as:

- "Move this task back by two weeks and reschedule its dependents."
- "Level the plan so that the same person is not assigned to overlapping tasks."
- "Replan around a delay in work that has already started."

The included CLI (`.claude/skills/schedule-adjust/cli.mjs`) performs CPM recalculation, resource leveling, validation, and impact reporting. It requires Node.js 18 or later and no additional installation. The CLI itself does **not** overwrite JSON files. The Skill first reports the proposed changes, asks for approval, and writes them only after approval. Before writing, it saves the previous state in a `versions[]` snapshot that you can compare or restore in the app.

### Estimate remaining effort

Ask the included [schedule-forecast Skill](.claude/skills/schedule-forecast/SKILL.md) how much effort a task might need at its current pace. Supply the date the progress was measured. You can also run the read-only command directly.

```shell
node .claude/skills/schedule-adjust/cli.mjs forecast plan.json --as-of 2026-09-08
```

At 30% complete after six working days, a steady pace of one person-day per working day implies 20 person-days in total and 14 remaining. The estimate includes the start and reference dates when they are working days. It accounts for Japanese holidays and project calendar overrides. Check actual time spent, especially for part-time work. The Skill uses `plan` to show the effects of a proposed extension on successors and fixed milestones before asking for approval.

### Use the Skills in Claude Code

Open this repository in Claude Code to use the project Skills in `.claude/skills/`. For a read-only estimate, try `/schedule-forecast Estimate the effort in plan.json as of 2026-09-08`. Use `/schedule-adjust` to review a schedule change.

To use the Skills in another project, install the plugin.

```shell
/plugin marketplace add lhideki/project-scheduler
/plugin install schedule-adjust@project-scheduler
```

With the plugin enabled, use the [plugin command format](https://code.claude.com/docs/en/skills). For example, run `/schedule-adjust:schedule-forecast Estimate the effort in plan.json as of 2026-09-08`.

### Move changes between the agent and the app

If you linked a local JSON file as described in [Link a JSON file from a synced folder](#link-a-json-file-from-a-synced-folder), select `Reload latest` after the agent edits it. Otherwise, export a JSON file, have the agent edit it, and import the result back into the app.

### Sync with Backlog

The same plugin includes `backlog-sync`, a Skill that keeps an exported plan and a
[Backlog](https://backlog.com/) project in sync through [`bee`](https://github.com/nulab/bee),
Nulab's official Backlog CLI. Install `bee` 1.1 or later and authenticate it first
(`npm i -g @nulab/bee`, then `bee auth login`).

- **Scheduler → Backlog**: create or update issues from the plan. Computed start and due
  dates come from `schedule-adjust`'s `recalc`, so the JSON format is unchanged.
- **Backlog → Scheduler**: read issue status back into `progress`, then hand off to
  `schedule-adjust` to replan and save.

Sync settings and the task-to-issue mapping live in a sidecar file next to the exported
JSON (`<file>.backlog.json`); the Project Scheduler JSON schema itself is not touched.
The Skill always shows a diff and asks for approval before writing to Backlog, and never
deletes issues automatically. See `.claude/skills/backlog-sync/` for the mapping template.

## JSON format

See the [JSON format reference](docs/json-format.md) for fields, types, and required properties. The reference is generated from the JSON Schema in the source code.

Imports currently accept only `schemaVersion: 1`. Different schema versions are not converted; schema-v1 JSON without newer optional fields remains supported.

## Development and rebuilding

`project_scheduler.html` is a generated artifact. The build bundles the React source from `src/entry.jsx` with [esbuild](https://esbuild.github.io/) and embeds it with the [Tailwind CSS](https://tailwindcss.com/) output into a single HTML file. Do not edit the generated HTML directly; rebuild it after changing the source.

Pushing to `master` runs the tests and build in GitHub Actions, then publishes the generated HTML to the [Live Demo](https://lhideki.github.io/project-scheduler/) on GitHub Pages as the Default, English, and Japanese pages. Pull requests run the same tests and build, and fail if a generated file is not up to date.

Tailwind CSS 4 uses the separate `@tailwindcss/cli` package. `src/input.css` explicitly scans JSX only, and `src/theme.css` keeps the established colors and fonts. Keep the CLI/framework versions aligned and regenerate the single HTML after CSS changes.

### Requirements

- Node.js `^20.19.0 || ^22.12.0 || >=24.0.0` for development and tests: 20.x from 20.19, 22.x from 22.12, or 24 and later. Node.js 21 and 23 are not supported. This is the range that Vitest 4 and Vite 8 both support. GitHub Actions uses Node.js 24.
- The bundled Skill CLI (`cli.mjs`) itself runs on Node.js 18 or later.

### Setup and verification

```bash
npm install
npm run test
npm run build
npx playwright install --with-deps chromium
npm run test:browser
```

Browser tests check the built HTML in Chromium and start a local server on `127.0.0.1:4173`. Pull-request CI also runs them and uploads screenshots, failure traces, and the HTML report as `browser-evidence-<commit>`. See [verification details](docs/import-validation.md#verification).

`npm run build` runs these six steps:

| Command | Output |
| --- | --- |
| `npm run build:js` | Bundles and minifies `src/entry.jsx` into `dist/bundle.js`. |
| `npm run build:css` | Generates `dist/output.css` from `src/input.css`. |
| `npm run build:html` | Embeds the JavaScript and CSS into `template.html` and generates `project_scheduler.html`. |
| `npm run build:docs` | Generates `docs/json-format.md` from the JSON Schema in the source code. |
| `npm run build:agent` | Bundles `src/agent/cli.js` into `.claude/skills/schedule-adjust/cli.mjs`. |
| `npm run build:readme` | Generates `README.md` from `README.en.md`. |

`npm run build:pages` generates the Live Demo pages from `project_scheduler.html` into `_site/` (`index.html`, `ja/index.html`, and `en/index.html`). It is not part of `npm run build`; GitHub Actions runs it before publishing. Set `PAGES_BASE_URL` to change the public URL used in the `hreflang` links.

### README files

`README.en.md` (English) and `README.ja.md` (Japanese) are edited by hand. `README.md` is generated from `README.en.md` by `npm run build:readme`: it has the same content, except that its Live Demo links point to the Default page. Do not edit `README.md` directly. `npm run test` fails if it is out of date.

### Project structure

```text
.
├── src/
│   ├── App.jsx              # Application state and top-level composition
│   ├── components/          # UI components, including WBS and Gantt views
│   ├── lib/                 # CPM, calendar, dependencies, JSON logic, and tests
│   ├── dom/                 # DOM helpers such as pointer dragging
│   ├── agent/               # Skill CLI, reusing the scheduling logic in src/lib
│   ├── entry.jsx            # React entry point
│   ├── input.css            # Tailwind CSS input
│   └── storage.js           # window.storage and localStorage integration
├── scripts/                 # HTML, Live Demo pages, README, JSON documentation, and Skill CLI generators
├── docs/                    # JSON reference and README images
├── .claude/skills/          # Claude Code Skills (schedule-adjust, schedule-forecast, backlog-sync)
├── .claude-plugin/          # Plugin marketplace metadata
├── template.html            # Source template for the distributable HTML
└── project_scheduler.html   # Generated distributable
```

## Known limitations

- Real-time multi-user editing and automatic cross-device synchronization are not supported. Use JSON export and import to share or transfer a plan.
- The working-day calendar uses a simplified implementation of Japanese public holidays. Use the `Calendar` tab to correct individual dates or add company-specific holidays.
- Undo and Redo retain the last 100 task operations, not changes to resources, sprints, or the calendar. Inside an input, Ctrl/Cmd+Z uses the browser’s text Undo; use the toolbar or move focus outside inputs for task Undo/Redo. Restoring a version clears task history.

## Feedback

Please report bugs and feature requests in [GitHub Issues](https://github.com/lhideki/project-scheduler/issues). If Project Scheduler is useful to you, a Star is always appreciated.

## License

[MIT License](LICENSE)

## Recurring tasks

Create daily, weekly (multiple weekdays), or monthly series, including alternate months and calendar month start/end. Each series uses one Gantt row with individually editable fixed-date bars. Automatic scheduling preserves occurrence dates and reports dependency/capacity conflicts. Rules and original-date overrides survive JSON, local saving, Undo/Redo, and version restoration. Endless rules use an explicit finite calculation period, independent of the viewport. See [rules, limits, dependencies, and JSON examples](docs/recurring-tasks.md).
