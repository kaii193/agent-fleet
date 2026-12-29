# The stuck column hides no owner work and drops no feature

Date: 2026-12-29 · Status: DONE

## Goal
"Agent chưa sửa được" holds only work the agents really gave up on, and a pull request names the fix task that really stopped.

## Success criteria
- A1: a pull request with a blocker only a person can clear stays in Needs you, also after an earlier fix task ended `done`. The "tried enough" and cost limits still lead to the stuck column. A stored code tells them apart, not the text.
- A2: a feature task the agents are stuck on is shown in that column.
- A3: a failed landing with a leftover `stopKind` and no `needsPerson` is not called stuck.
- A4: a fix task closed as `replaced` is not reported as "agent kết luận không có gì phải sửa"; the worker reports the newest fix task of the pull request.
- A5: real final stops, features at work, sub-tasks and `not-needed` tasks an agent concluded stay as they were.

## Decisions
- `unfixableCode` has a fourth value, `fix-not-created`, for a fix task that could not be written or created. It needs the person.
- A review saved before the code existed needs the person: shown once too often is better than hidden.
- The code counts only for the commit it was written for.
- The worker still rewrites and updates the base only for its own fix tasks. `reportedFixTaskId` holds the task the texts are about.
- `groupTasks` moved from `TasksView.tsx` to `board-groups.ts`, so a test runs the board's own grouping.

## Result
```
stuck-pull-request-blocker.test.ts   8 passed
replaced-fix-reason.test.ts          4 passed
agents-stuck-feature.test.ts         3 passed
agents-stuck-landing.test.ts         2 passed
agents-stuck-kept.test.ts            6 passed
related daemon, app, shared tests    912 passed
not-needed-check                     35/35
```
- The column was not looked at in a real window for this change.
