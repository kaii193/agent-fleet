# The board, status and dependency parts work together on one branch

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

Check the parts of `feat/task-board-and-statuses` on the branch that holds all of them, and correct what does not fit together.

## Success criteria

- C1 The six end-to-end checks of the parts pass on the same code.
- C2 A state file written by the version before this branch opens with every task still there.
- C3 A task stopped because the earlier pull request was closed can be passed once that one is open again, and its pull request then follows the earlier one to the target branch.

## What did not fit

- The board check expected "waits for" in the task detail, but the dependency part now writes "runs after … is finished" or "… is merged", so a reader knows which one it is. The check expects the new sentence, with the full task name.
- A reopened task keeps its open pull request. Marked as done elsewhere, it left "Needs you" and took the pull request with it, even with setup left. The pull request is now listed on its own, like one without a task.
- The board check right-clicked a card before the page had finished scrolling to it. The menu closes on a scroll, so the check failed about one run in three. It now waits for the scroll first.
- "Pass → Done" skipped what Resume does for a closed earlier pull request. The task kept the "closed" mark, so its pull request never moved to the target branch and was held for ever. Pass now does the same check: it refuses while the earlier pull request is closed, and clears the mark once it is open again.
- Passing a task whose own pull request was already open tried to land again from a worktree that was gone. It now goes back to Done with that pull request.
- Opening unfinished work (Task Rescue Worker, or a draft when the rounds run out) shares the landing step, so it clears the mark there too; landing still stops the task if the earlier pull request is closed.
- The fake Claude of the dependency check reported its session only at the end, so a run stopped midway had no worktree. It now reports it first, like Claude Code.

## How to verify

```bash
node scripts/e2e/board-layout-check.mjs
node scripts/e2e/not-needed-check.ts
node scripts/e2e/setup-gate-check.ts
node scripts/e2e/rescue-gave-up-check.ts
node scripts/e2e/task-detail-check.mjs
node scripts/e2e/dependency-chain-check.ts
pnpm exec vitest run packages/app/src/renderer/src/attention.test.ts packages/daemon/test/work-hold.test.ts
```

## Result

```
74/74 checks passed    board-layout-check.mjs (12 runs in a row)
33/33 checks passed    not-needed-check.ts
59/59 checks passed    setup-gate-check.ts
40/40 checks passed    rescue-gave-up-check.ts --shots (37/37 without)
89/89 checks passed    task-detail-check.mjs
43/43 checks passed    dependency-chain-check.ts
```

A state file written by the daemon of `0a47b0a` kept its 16 tasks and their ids over two starts of this branch.
