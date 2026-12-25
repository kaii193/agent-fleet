# A card in "Needs you" says in two short Vietnamese sentences what is going on and what to do

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A person reads a card at a glance: one sentence on what is happening, one on what they must do. The full text stays on the task page.

## Success criteria

- C1 At 1280x860 every kind of card shows both sentences in at most 3 lines, with nothing cut.
- C2 No path, backtick, `**`, task id or English written by the app is on the card; names and button words stay.
- C3 Three wordings of one setup count as one; three different ones show 3 and the first.
- C4 Without a usable summary the card shows the template of its kind.
- C5 The task page shows each setup item in full, one per line.
- C6 Confirming a card with merged duplicates ticks every original box.
- C7 While another box is open the pull request is not merged; the existing setup gate checks still pass.

## Decisions and trade-offs

- The limit is lines, not characters. A card has about 162 px for text, and `MAP_API_KEY` is far wider than a Vietnamese word of the same length: 78 characters took 4 lines, 85 others took 3. `cardLinesOf` adds the widths of Segoe UI 12 px letters, measured in Edge, and wraps at 160 px. Changing the font size or padding of the card means measuring again.
- Without a model, two setup items are the same work only when their meaningful words are equal and in the same order, and their names, numbers, negations and folders agree. Words such as "khoá" or "file" are filler only beside a name such as `MAP_API_KEY` or `.env`. A doubtful pair counts as two.
- While a fix task of a pull request waits for the person, the card of that pull request points to the fix task. `standingOf` is unchanged, so the task page keeps its own text.
- In the check, the fake `gh` holds the first listing until the app has read the original notes. Without this, a slow first start of the app let the worker rewrite one note first, and the check failed.
- A reply is checked twice: in the daemon, which asks once more, and in the app before it is shown.
- One card summary runs at a time, once per note. A failed note is tried again when it changes or the daemon restarts.
- The original note is saved next to the sentences, so a summary of an older note is never shown.
- `needs-input` becomes `on-hold` when the daemon starts, so the check shows that stage through the relay pipe, as `board-layout-check.mjs` does.

## How to verify

```bash
node scripts/e2e/needs-you-card-check.ts [folder for the screenshots]
node scripts/e2e/setup-gate-check.ts
pnpm exec vitest run packages/app/src/renderer/src/needs-you-card.test.ts packages/daemon/test/card-summary.test.ts
pnpm exec vitest run packages/app/src/renderer/src/needs-you-card-stuck-fix.test.ts packages/shared/test/needs-you-different-works.test.ts
```

They use the fake summarizer and the fake GitHub, and call no model.

## Result

```
77/77 checks passed          needs-you-card-check.ts
60/60 checks passed          setup-gate-check.ts
63 passed                    the first two unit test files
15 passed                    the stuck fix and different works tests
```

## Rollback

Revert the pull request. An older version drops `cardSummary` when it loads `state.json`. This was not run.

## Not done / follow-ups

- The real model was not called, so how often it writes sentences short enough is unknown. Look at a few real cards after the update.
