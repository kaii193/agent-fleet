# Status labels on ticked task rows stay readable

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

In the light theme, "Failed" and the other labels on a ticked row of the task list are easy to read, and the row still looks ticked.

## Success criteria

- C1 Light, pointer on a ticked "Failed" row: the text measures at least 4.6:1; with the old colours it measures less.
- C2 Light, pointer outside the list: every enabled text on ticked rows, all 13 stages included, measures at least 4.5:1.
- C3 A ticked row and an unticked row have different backgrounds.
- C4 `hover-contrast-check.mjs` keeps its 4 checks and adds 2 for a ticked "Failed" row (4.6 with the pointer on it, 4.5 with the pointer outside).
- C5 Dark: "Failed" is still `#ff6b70`, and the existing theme checks pass.

## Decisions and trade-offs

- The labels were translucent, so the ticked row's blue darkened them. On a ticked row they are now mixed into `--panel`, which gives them the colours they have on an unticked row at rest. The row's background and every colour token are unchanged.
- "Done" is only 4.594 on white, so a paler ticked row could not have been enough.
- The P0, P1 and P2 chips had the same fault and get the same fix. So do the labels in the dark theme.
- The new script sends task updates to the app to show all 13 stages on ticked rows: a running task cannot be ticked, but a ticked task that is resumed keeps its tick.
- The new script measures the old colours on every run and requires them to miss 4.6, so the check keeps proving it can catch the fault.
- Helpers used by both scripts are in `scripts/lib/task-list-contrast.mjs`.

## How to verify

```bash
node scripts/e2e/selected-row-contrast-check.mjs [folder for the screenshots]
node scripts/e2e/hover-contrast-check.mjs [folder for the screenshots]
node scripts/e2e/theme-check.mjs
```

They start isolated daemons and apps, and call no model.

## Result

Before the CSS change:

```
FAIL 1 light, ticked row, pointer on the row: "Failed" reaches 4.6:1 — "Failed" #b8252b on row #f7f8f9 measures 4.234:1
FAIL 2 light, pointer outside the list: every enabled text on ticked rows reaches 4.5:1 — lowest of 222 texts: 3.903:1 "Done", 3.903:1 "Done", 3.903:1 "Done"
4/6 checks passed            selected-row-contrast-check.mjs
FAIL 2 light, ticked row, pointer on the row: "Failed" reaches 4.6:1 — "Failed" #b8252b on row #f7f8f9 measures 4.234:1
FAIL 2 light, ticked row, pointer outside the list: "Failed" reaches 4.5:1 — "Failed" #b8252b on row #f7f8f9 measures 4.234:1
4/6 checks passed            hover-contrast-check.mjs
```

After:

```
PASS 1 light, ticked row, pointer on the row: "Failed" reaches 4.6:1 — "Failed" #b8252b on row #f7f8f9 measures 5.000:1
PASS 1 the old colours on the same row stay below 4.6:1 — "Failed" #b8252b on row #f7f8f9 measures 4.234:1
PASS 3 light: a ticked row and the unticked row below it have different backgrounds — ticked cell color(srgb 0.141176 0.341176 0.839216 / 0.08), shown as #e6ebf6; unticked cell rgba(0, 0, 0, 0), shown as #ffffff
PASS 2 light, pointer outside the list: every enabled text on ticked rows reaches 4.5:1 — lowest of 222 texts: 4.594:1 "Done", 4.594:1 "Done", 4.594:1 "Done"
PASS 2 all 13 stages, 4 priorities and 3 risks were measured on ticked rows — none missing
PASS 5 dark: "Failed" is still #ff6b70 — "Failed" #ff6b70 on row #232428 measures 5.025:1
6/6 checks passed            selected-row-contrast-check.mjs
6/6 checks passed            hover-contrast-check.mjs
31/31 checks passed          theme-check.mjs
```

## Not done / follow-ups

- In light, "Done" (4.34) and "Approve plan" (4.37) on an unticked row are still below 4.5 while the pointer is on their row, as noted in `2026-12-25-failed-readable-on-hover.md`.
