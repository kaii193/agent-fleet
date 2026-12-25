# Restarted tasks resume after reopening and live worktrees survive cleanup

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A task that a person stopped and started again goes on after Agent Fleet reopens, and "Clear leftover worktrees" never deletes a folder a live run works in.

## Success criteria

- C1 Stopped during its review, started again, closed while the gates run: after reopening the review runs and the task is not marked as stopped by a person.
- C2 A replacement run after a lost session: its worktree is neither listed nor removed.
- C3 A fix round, queued or running, in a reused worktree: the same.
- C4 A task stopped and not started again stays stopped.
- C5 A worktree no run needs is still removed.
- C6 Interrupted runs still resume in their session.

## Decisions and trade-offs

- `startReview` clears the ids of the earlier review when it begins. Counting only the runs stopped in this restart was rejected: a stop saved just before a crash would be missed and the task would start again.
- When a review round ends without a new QC run and the task then finishes, the older review's worktree stays until "Clear leftover worktrees".
- A worktree is needed when any queued or running run, or a current run of an unfinished task, has the same project and worktree name. Worktrees of finished tasks stay cleanable.

## How to verify

```bash
pnpm exec vitest run packages/daemon/test/restart-after-start-again.test.ts packages/daemon/test/leftover-worktree-in-use.test.ts
node scripts/e2e/resume-after-restart-check.ts
```

## Result

```
before: stage=failed, isStoppedByPerson=true, agents started=0          1 failed | 1 passed
after:  stage=reviewing, isStoppedByPerson=false, agents started=1      2 passed
before: {"listed":1,"removed":1,"isWorktreeKept":false,...}             4 failed
after:  {"listed":0,"removed":0,"isWorktreeKept":true,...}              4 passed
20/20 passed                                                            resume-after-restart-check.ts
```

## Follow-ups

- The Develop step has a similar, shorter gap: closing the app exactly while `dropSupersededDevRuns` deletes the old worktree can still record the task as stopped by a person.
