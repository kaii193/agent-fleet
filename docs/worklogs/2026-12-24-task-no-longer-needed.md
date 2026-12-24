# A task no longer needed has its own stage

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A task that is not needed any more says who closed it and where the work was done, instead of looking rejected by a person.

## Success criteria

- C1 The sweep closes a task fixing a merged or closed pull request as `not-needed`, by Agent Fleet, with the link.
- C2 The board shows it in "No longer needed", collapsed, under Finished; it is not counted as stopped. A person's rejection stays in "Rejected".
- C3 In the app a person marks a task "Đã xong ở nơi khác" with a commit or a pull request, and the detail says so.
- C4 The same through MCP, also for a rejected task.
- C5 A wrong request is refused with a reason and changes nothing.
- C6 Dependents go on after "done elsewhere", and stay blocked after Agent Fleet closed the task.
- C7 Old state is converted once, after a backup with the same bytes.
- C8 The sweep does everything else as before; a task's own pull request closed without a merge is still a failure.

## Decisions and trade-offs

- `isDoneForDependents` in `packages/shared` is the one rule for "the next task may start" and for "a sub-task is finished".
- The backup and the conversion happen inside `StateStore.load()`, because the daemon rewrites `state.json` right after loading it.
- The conditions for marking are checked again after the commit or pull request was looked up, in the same step as the write: the task may have started meanwhile.
- The sweep looks at the task again after asking GitHub, so it does not overwrite a task a person marked in between.
- The card names who closed the task first, because it shows two lines only.
- After marking, the app opens the task's detail, because its card moves into a collapsed group.
- A commit is looked up on `origin`: a repository without that remote can only use a pull request.

## How to verify

```bash
node scripts/e2e/not-needed-check.ts
node scripts/e2e/sweep-check.ts
node scripts/e2e/board-layout-check.mjs [folder for the screenshots]
pnpm exec vitest run packages/app packages/daemon/test/closure.test.ts packages/daemon/test/persistence.test.ts
```

They start isolated daemons and apps, and call no model and no GitHub.

## Result

```
33/33 checks passed          not-needed-check.ts
exit code 0                  sweep-check.ts, every line PASS
71/71 checks passed          board-layout-check.mjs
Tests  69 passed (69)        packages/app
Tests  99 passed (99)        seven test files of packages/daemon, with closure and persistence
```

## Rollback

Quit the app and the daemon. To keep later work, change each `"stage": "not-needed"` in `state.json` to `"rejected"`; the older version ignores `closure`. To go back to the moment before the update, put the `.bak` file back as `state.json`; everything after it is lost. Then install the older version. This was not run.

## Not done / follow-ups

- A Claude session opened before the update keeps the old MCP server and describes the new stage as "Agents are working" until it is restarted.
- The closed line of the sweep still counts closed tasks under "retried", as before.
