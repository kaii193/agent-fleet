# Task board with four columns, what needs a person first

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A person opening the Tasks tab sees at once what waits for them, on a board that fits the window.

## Success criteria

- C1 Four columns in order: Needs you, Waiting, Agents working, Finished. Each task that is not a feature parent has one card in one group.
- C2 A group without a task is not shown. Rejected and Archived start collapsed.
- C3 A Needs you card shows the whole action. Only P0 and P1 show a priority.
- C4 Sweep and Running now share one line, which shows sweep errors and the usage limit pause while closed.
- C5 Dragging between On hold and Queued works when the target group is empty.
- C6 Nothing overflows at 1600 and 1100 pixels, light and dark.
- C7 The text for an empty board stays.
- C8 Context menu, selection, filters, List and archive still work; "stopped" equals the failed cards on the board.

## Decisions and trade-offs

- `board-groups.ts` is the only place that names, orders and collapses groups. The List filter uses it too.
- A failed task sits under Agents working only while Agent Fleet still handles it: it retries by itself, or the Task Rescue Worker is on and may act. Otherwise it needs a person.
- The dragged state is set one tick after `dragstart`: revealing a group at once moves the card under the pointer, and Chromium can then cancel the drag.
- The number of sweep errors comes first in the closed line, because the end of the line is cut at 1100 pixels.
- Refresh closes the activity line, as it closed the sweep details before.

## How to verify

```bash
node scripts/e2e/board-layout-check.mjs [folder for the screenshots]
pnpm exec vitest run packages/app
```

The script starts isolated daemons and apps and calls no model and no GitHub. The daemon turns `needs-input` into `on-hold` when it starts, so that one card is shown through a relay pipe.

## Result

```
60/60 checks passed
Test Files  5 passed (5)
Tests  80 passed (80)
```

## Not done / follow-ups

- `scripts/e2e/run-e2e.mjs` follows the new test ids but was only syntax checked: it calls the real model.
- The drag is driven by Chromium's debug input, not by the Windows pointer.
- A task that used every rescue stays under "Retrying or waiting for rescue": the app does not get that fact from the daemon yet.
