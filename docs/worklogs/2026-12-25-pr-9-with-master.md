# Pull request 9 and master work together

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

The short "Needs you" cards of pull request 9 work together with the default skills and the resume after a restart from `master`.

## Success criteria

- C1 No conflict marker is left and the code of both sides is there.
- C2 The card of a task with an open setup box and a stopped or missing fix task shows only two short sentences and the confirm button.
- C3 The page of that task shows the full setup text, the fix task and its reason.
- C4 The end-to-end checks of both sides pass without a real model.

## Decisions and trade-offs

- The three conflicts were import and export lines. Each keeps the names of both sides; no product behaviour changed.
- The card does not mention the stopped fix task. The reason is on the task page, so `open-box-reason-screens.ts` now checks the long text there and checks the short sentences, their lines and leaked details on the card.

## How to verify

```bash
node scripts/e2e/needs-you-card-check.ts
node scripts/e2e/open-box-reason-screens.ts
node scripts/e2e/skills-notice-check.mjs
node scripts/e2e/resume-after-restart-check.ts
node scripts/e2e/skill-bundle-order-check.ts
node scripts/e2e/default-team-check.ts
node scripts/e2e/setup-gate-check.ts
```

## Result

```
77/77 checks passed             needs-you-card-check.ts
PASS                            open-box-reason-screens.ts
PASS: 41 of 41 checks passed    skills-notice-check.mjs
20/20 passed in 72.2 s          resume-after-restart-check.ts
PASS                            skill-bundle-order-check.ts
PASS: 67 of 67 checks passed    default-team-check.ts
60/60 checks passed             setup-gate-check.ts
```

- C1 PASS: no marker in the worktree.
- C2 PASS, C3 PASS: the second line.
- C4 PASS: all lines.

## Not done / follow-ups

- None.
