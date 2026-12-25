# "Failed" in the task list stays readable in the light theme

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

In the light theme, "Failed" in the task list is easy to read while the pointer is on its row.

## Success criteria

- C1 Light, pointer on a "Failed" row: the text measures at least 4.6:1; the old `#be272d` measures less.
- C2 Light, pointer outside the list: every enabled text in the list measures at least 4.5:1.
- C3 Dark: "Failed" is still `#ff6b70`, and the existing theme checks pass.

## Decisions and trade-offs

- The light value of the shared `--failed` goes from `#be272d` to `#b8252b`, so red stays the same everywhere. Red buttons, borders and error text in light get slightly darker too.
- The background of a hovered row is unchanged: a paler one could let the old red pass.
- The new script measures the old red on every run and requires it to miss 4.6, so the check keeps proving it can catch the fault.
- `theme-check.mjs` is unchanged.

## How to verify

```bash
node scripts/e2e/hover-contrast-check.mjs [folder for the screenshots]
node scripts/e2e/theme-check.mjs
```

They start isolated daemons and apps, and call no model.

## Result

Before the colour change:

```
FAIL 1 light, pointer on the row: "Failed" reaches 4.6:1 — "Failed" #be272d on row #f7f8f9 measures 4.496:1
3/4 checks passed
```

After:

```
PASS 1 light, pointer on the row: "Failed" reaches 4.6:1 — "Failed" #b8252b on row #f7f8f9 measures 4.720:1
PASS 1 the old red #be272d on the same row stays below 4.6:1 — "Failed" #be272d on row #f7f8f9 measures 4.496:1
PASS 2 light, pointer outside the list: every enabled text reaches 4.5:1 — lowest of 290 texts: 4.594:1 "Done", 4.594:1 "Done", 4.594:1 "Done"
PASS 3 dark: "Failed" is still #ff6b70 — "Failed" is #ff6b70
4/4 checks passed            hover-contrast-check.mjs
31/31 checks passed          theme-check.mjs
```

## Not done / follow-ups

- In light, "Done" (4.34) and "Approve plan" (4.37) are still below 4.5 while the pointer is on their row. If the real mouse rests on such a row, the task list check of `theme-check.mjs` can fail.
