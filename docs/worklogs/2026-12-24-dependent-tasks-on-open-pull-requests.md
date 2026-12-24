# A dependent task starts when the earlier one is finished, without waiting for its merge

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A task that depends on another in the same repository and target branch starts on top of the earlier task's open pull request, and its own pull request follows that one safely until both are merged.

## Success criteria

- C1 The later task starts while the earlier pull request is open, with its code in the worktree.
- C2 It waits for the merge with `wait_for_merge`, in another repository, with another target branch, or with two earlier branches that are not one chain.
- C3 A draft or stopped earlier task does not release it.
- C4 The later pull request shows only its own change, links the earlier one and is not merged before it.
- C5 After a squash merge it goes into the target branch without the old change, is reviewed again and merges; nothing is force-pushed.
- C6 New commits of the earlier pull request are in the later branch before its pull request opens.
- C7 When the earlier pull request is closed unmerged, the later task needs a person and names the choices.
- C8 The board says which kind of wait it is; the form offers the earlier tasks and the merge choice; MCP and the guide state the rule.
- C9 Sub-tasks and old state files behave as before.

## Decisions and trade-offs

- `dependency-gate.ts` is the one rule for starting; the scheduler, the start of a task and the wait shown in the app all use it.
- Moving to the target branch uses a bridge commit: the new base's tree with the previous base as parent. Merging it, then recording the real base commit as the merge parent, gives an ordinary merge that can be pushed without force and does not repeat a squashed change.
- The move happens only once the target branch contains the earlier merge commit, one pull request of a chain at a time.
- Whether a move is already done is read from git (the branch contains the merge commit), not from a saved flag, so a restart in the middle is safe.
- When the PR Reviewer Worker watches a pull request, its review says whether it is a draft; the landing's own copy is not refreshed then.
- An earlier task that only waits for GitHub auto-merge counts as finished.
- Right after a move the worker can still hold the old head commit. GitHub refuses that merge, the worker logs it, and the next check reviews the new commit.
- A task with one merged and one open dependency starts on the open branch only when that branch holds the merged work: the open task came after the merged one, or git finds the merge commit in it. Otherwise it waits for the merge; if git cannot tell, it waits too.
- While new work is held for an app update or a shutdown, following stacked pull requests is skipped too, because it can push and change a pull request's base. It goes on at the next check after the hold.
- End-to-end scripts delete their temporary folder with `scripts/lib/temporary-folder.mjs`. `rmSync` does not retry `EPERM`, so a git process still running there failed checks that had passed.
- `fake-gh.mjs` lists the files git reports, and keeps `src/feature.ts` when git has none, which older scripts rely on.

## How to verify

```bash
node scripts/e2e/dependency-chain-check.ts
node scripts/e2e/dependency-wait-screens.ts [folder for the screenshots]
pnpm exec vitest run packages/daemon packages/app
```

## Result

```
PASS 1. the later task ran while the earlier pull request was open, with its code in the worktree
PASS 1. its developer and its planner are told what the branch already holds
PASS 1. a third task depending on both runs on top of the same chain
PASS 5. the later pull request shows only its own files
PASS 5. it links the earlier pull request
PASS 5. PR Reviewer Worker does not merge it before the earlier one
PASS 6. the worker squash-merged the earlier pull request
PASS 6. the later pull request now goes into the target branch and does not repeat the merged change
PASS 6. nothing was force-pushed
PASS 6. it was reviewed again on the new commit and merged
PASS 6. the third pull request follows the same way and main holds all the work
PASS 6. when the move conflicts, a fix task resolves it and the pull request still reaches the target branch
PASS 6. and it merges
PASS 2. a task created through MCP keeps wait_for_merge
PASS 2. a task that asks to wait for the merge waits
PASS 2. a task in another repository waits for the merge
PASS 2. a task with two earlier branches that are not one chain waits for the merge
PASS 3. a task with another target branch waits for the merge
PASS 2. with only one of the two branches merged, it still waits for the other
PASS 2. once merged, they start from the target branch
PASS 1. a task runs on an open pull request whose branch already holds the other, merged task
PASS 4. the earlier task only has a draft pull request: the later task does not run
PASS 4. the earlier task stopped: the later task does not run
PASS 4. it runs once the pull request is ready for review
PASS 7. a commit added to the earlier pull request is in the later branch when its pull request opens
PASS 8. the later task needs a person, naming the closed pull request and the choices
PASS 8. a later task that was still working stops the same way
PASS 8. it is not merged
PASS 8. Resume is refused while the pull request stays closed
PASS 8. after the pull request is reopened, Resume puts the task back to waiting for its merge
PASS 8. when GitHub closed the later pull request too, the reason names both
PASS 8. marking the earlier task done elsewhere and Resume moves the pull request to the target branch
PASS 12. two sub-tasks still run one after the other through the shared branch, without pull requests
PASS 11. create_task describes the new rules
PASS 11. update_task describes the new rules
PASS 11. the task writing guide says the same
PASS 13. a file from an older version opens and its tasks do not wait for the merge
37/37 checks passed in 73 s

PASS 9. each waiting card says what it waits for — "After Trang giỏ hàng is finished" | "After Bảng giá mới is merged"
PASS 10. the form sends the earlier task and the merge choice — saved: dependsOn=["landed"] waitForMerge=true

After merging feat/task-board-and-statuses (app update, rescue gave up):
vitest run packages/app packages/daemon packages/shared scripts: 39 files, 488 tests passed
rescue-gave-up-check 37/37, update-check 39/39
pr-review-check 33/33, setup-gate-check 59/59, not-needed-check 33/33, rescue-check 21/21, sweep-check exit 0
```

- C1 — PASS: the lines of 1. C2 — PASS: 2 and 3. C3 — PASS: 4. C4 — PASS: 5. C5 — PASS: 6. C6 — PASS: 7. C7 — PASS: 8. C8 — PASS: 9, 10 and 11. C9 — PASS: 12 and 13.

## Not done / follow-ups

- `scripts/e2e/epic-check.ts` fails, with this change and on the code before it alike: its fake plan has no completion criteria, so the intake gate parks every task.
- GitHub itself was not used. The checks use real git repositories and `fake-gh.mjs`.
