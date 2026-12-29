# The PR Reviewer Worker finishes each pull request or hands it over

Date: 2026-12-29 · Status: PARTIAL: C1 to C8 pass with a fake review agent; not yet run with a real one

## Goal

A pull request no longer goes around "review, fix task, review again" without an end. It merges, or it stops with a reason a person can act on, after a known number of fixes and a known cost.

## Success criteria

- C1 From the second review round only a severe finding holds the merge. Another wording that reaches the same code as an earlier finding is a new finding, not the earlier one left unfixed.
- C2 One fix task for review findings and one for CI per pull request; a refused task does not count, a conflict does not either, three in total. After that a person gets it.
- C3 No fix task starts once the reviews and fix tasks of one pull request cost 15 USD; a fix task gets only what is left.
- C4 Open pull requests into the same branch that change the same files are reviewed and fixed one after another, oldest first. One that is ready still merges. None waits for one that needs a person or that itself waits for another.
- C5 A test file that is new in the pull request does not hold it as "old test changed".
- C6 The task with deferred findings stays On hold until a person starts it.
- C8 A review whose run breaks off starts again by itself: at most twice per commit, and without counting the ones the usage limit cut off.
- C7 The other gates still hold: failing CI, a conflict, an unconfirmed setup, an old test that really changed.

## Decisions and trade-offs

- The cost of the task that opened the pull request is not counted: it was spent before the worker had a say.
- The limit is checked before a fix starts and between its rounds, so one running round can go over it.
- The cost of reviews made before this version is not known and counts as 0.
- Fewer rounds means that some rare findings are merged as notes. That is the intended trade.
- A review of a new commit still runs past 15 USD: without it a pull request that a person fixed could not merge.
- Known limit: an older pull request whose CI never ends keeps newer ones on the same files waiting.
- In review-only mode nothing waits for an older pull request, because nothing there merges or fixes it.
- Files under `docs/` and Markdown files do not count as shared files.
- Expectations changed on purpose, because the rule changed: `scripts/e2e/review-stop-check.ts` (round 2 instead of 3, no second fix task, follow-up stays On hold). Its fake pull requests, and those of `fix-task-ready-check`, now really change the old tests their task recorded. Fake pull requests in two other tests got files of their own.

## How to verify

```bash
pnpm exec vitest run packages/daemon/test/pr-worker-finishes.test.ts
node scripts/e2e/review-stop-check.ts
node scripts/e2e/reviewed-test-change-check.ts
node scripts/e2e/pr-review-check.ts
node scripts/e2e/fix-task-ready-check.ts
```

## Result

```
pnpm test on GitHub                         passed on the commit that opened the pull request
pr-worker-finishes, late-review-merge-window, fix-task-rewrite   Tests 35 passed (with C8)
review-stop-check                           54/54 checks passed
reviewed-test-change-check                  41/41 checks passed
pr-review-check                             33/33 checks passed
fix-task-ready-check                        64/64 checks passed
pnpm -r typecheck, pnpm lint                no error
```

Without the change in `src`, 8 of the first 12 new tests fail. CI runs the whole suite on the final code. Not proven here: how a real model sorts findings with the new severe list; the first real pull request shows that.
