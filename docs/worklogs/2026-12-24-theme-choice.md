# Choose light, dark or System theme inside the app

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A person picks the light or dark theme, or follows Windows, from the header of the app, and the choice is remembered.

## Success criteria

- C1 System dark, pick Light: the page, inputs, selects and window frame turn light at once, without a reload.
- C2 The same for Dark while the system is light.
- C3 With Light or Dark picked, a change of the system theme changes nothing.
- C4 The choice survives quitting the app, and the first content already has its colours.
- C5 System, nothing saved, or a broken saved value: the app follows Windows.
- C6 The control is visible in the header of every tab, works with the arrow keys and is named "Theme".
- C7 In light, every enabled text on the board, a task detail and the new task form reaches 4.5:1.
- C8 The existing app checks still pass.

## Decisions and trade-offs

- Each colour is written once with `light-dark()`; `data-theme` only sets `color-scheme`, so native inputs and scrollbars follow.
- `nativeTheme.themeSource` is set too, for the title bar and the menu bar.
- The window is shown on `ready-to-show`, a fraction of a second later than before, so it never opens on the other theme.
- `--muted` was not in the plan's list. It is darker in light (`#646a73` to `#60666f`), because the reason in a feature's failure box measured 4.41, and 4.32 for the worst feature colour.
- Card borders fade for 120 ms, as before; the text and the backgrounds change at once.

## How to verify

```bash
node scripts/e2e/theme-check.mjs [folder for the screenshots]
node scripts/e2e/task-detail-check.mjs
node scripts/e2e/board-layout-check.mjs
pnpm exec vitest run packages/app
```

They start isolated daemons and apps, and call no model.

## Result

```
31/31 checks passed          theme-check.mjs
88/88 checks passed          task-detail-check.mjs
71/71 checks passed          board-layout-check.mjs
Tests  75 passed (75)        packages/app
```

Lowest light text: board 4.68, any feature colour 4.58, task detail 5.79, new task form 4.61, task list 4.59.

## Not done / follow-ups

- The contrast of the other tabs (PRs, Workers, Agents, Workflows) was not measured.
