# Console layout for the app

Date: 2026-11-30 · Branch: feat/console-layout (uncommitted) · Status: DONE

## Goal
Make the running app easy to watch: each project a lane, each run a status card, counters and slot use on top, failed or interrupted runs pulled into a "Needs you" section, and run details in a side drawer — using today's data, before workspaces exist.

## Success criteria
- [x] U1: each project with runs is a lane of run cards with a coloured status label; projects without runs fold into one "Idle" line.
- [x] U2: the header shows running, queued and failed counts and slots in use against the daemon's limit.
- [x] U3: failed and interrupted runs appear under "Needs you"; clicking one opens its details.
- [x] U4: every existing feature still works — the full e2e suite passes.
- [x] U5: readable in light and dark themes and at a narrow window width.

## Decisions and trade-offs
- New daemon method `getDaemonInfo` (`{ maxConcurrentRuns }`) because U2 needs the limit; the protocol gains one read-only method.
- Header counts follow the project filter; "slots in use" always counts the whole machine, since the limit is global.
- "Needs you" lists failed and interrupted runs from the last 24 hours, so old failures do not pile up forever.
- `RunList` and `ProjectPanel` are replaced by `ProjectLanes`, `RunCard` and `ProjectRail`; the old files are removed. Every `data-testid` the e2e suite uses was kept.
- Pure logic (counting, grouping, attention selection, elapsed time) lives in `console-model.ts` with its own tests; components stay presentational.
- Found while verifying: a daemon crash would leave no trace, because its stderr is discarded. The daemon now logs `uncaughtException` / `unhandledRejection` to `daemon.log` before exiting (code 70).
- The e2e suite can now save screenshots (`AGENT_FLEET_E2E_SCREENSHOT_DIR`) in light, dark and 700px-wide variants via the DevTools protocol, and reports the form state when run creation times out.
- Size: 22 files, +1193/−223 lines, about 600 of them the rewritten stylesheet. One logical change (the layout); the stylesheet cannot be split from the components it styles. Reading order: `console-model.ts` → `app-state.ts` → `App.tsx` → components → `styles.css`.

## How to verify
```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
AGENT_FLEET_E2E_SCREENSHOT_DIR=<dir> node scripts/e2e/run-e2e.mjs all
```

## Result
```
=== typecheck exit=0
=== lint exit=0
=== test exit=0
=== build exit=0
      Tests  113 passed (113)
```
```
PASS U2 header shows slots in use against the daemon limit, and the queued count — 2/2slots in use · 1queued
PASS U1 runs appear as status cards inside their project's lane — lanes=1 cards=queued,running,running,succeeded
PASS U3 interrupted runs are listed under Needs you — 2 cards
PASS U3 clicking a Needs-you card opens that run's details — e4c7b426-7a08-4e73-a434-e803c5442fac
screenshots written to …\scratchpad\console-shots
SUMMARY: 29/29 passed
```
Screenshots `light-wide.png`, `dark-wide.png`, `light-narrow.png` reviewed: correct layout in both themes; at 700px the rail becomes chips with no sideways scroll. One defect seen and fixed afterwards: "Needs you" cards printed the whole long prompt; titles are now clamped to two lines (CSS only, gates re-run green, not re-screenshotted).

- U1 — PASS (e2e line above; idle folding covered by `groupRunsByProject` unit tests because the e2e has one project).
- U2 — PASS · U3 — PASS · U4 — PASS (29/29, all phase 1 checks included) · U5 — PASS (screenshots).

## Not done / follow-ups
- Flaky once, twice in a row, then not reproducible: the e2e timed out creating the second run through the UI while my dev instance of the app was also running. The suite now records the form state on that timeout so the next occurrence explains itself.
- Workspaces, the Tasks/Agents/Activity tabs and daily cost need the phase 2 daemon work.
- `pnpm build` while `pnpm dev` is running ended the dev app; run one at a time.
