# Pause on the Claude usage limit and resume afterwards

**Status:** DONE (code and gates); daemon restart covered in Result.

## Goal

When Claude reports its usage limit ("You've hit your 5-hour limit · resets 8:10pm"), agents stop starting new work until the reset time. Interrupted tasks keep their progress and continue from the same step once the limit resets. They are not parked On hold with their progress reset.

## Not in scope

- Changing the retry count or the sweep interval.
- Restoring the progress that task 9c433910 already lost before this fix.

## Success criteria

1. A run whose result is an error matching the usage-limit text marks the daemon paused until the parsed reset time plus 1 minute, or now plus 30 minutes when no time is given.
2. While paused, no queued run and no waiting task starts.
3. The task of an interrupted run goes back to Queued, or to On hold if it was held, with its steps and progress kept. An interrupted readiness check is cleared so it runs again.
4. The pause survives a daemon restart (persisted in `state.json`).
5. The app shows a banner with the resume time while paused.
6. When retries are exhausted, the task is parked at its current step instead of being reset.
7. Gates: typecheck, lint and tests pass.

## Changes

- `packages/daemon/src/usage-limit.ts`: detects the message and parses the reset time.
- `orchestrator.ts`:
  - `pausedUntil` is loaded and persisted;
  - `isPaused` gates `startQueuedRuns` and `pumpTasks`;
  - the limit is recorded from the result event;
  - `finishRun` pauses and stores `usageLimitResetAt` on the run;
  - `describeDaemon` returns `pausedUntil`.
- `task-coordinator.ts`:
  - `waitForUsageLimit` sends the task to its resting stage with progress kept;
  - `failRetryably` uses `parkAtCurrentStep`.
- Shared types and the state schema gain `Run.usageLimitResetAt` and `DaemonInfo.pausedUntil`.
- App:
  - polls `getDaemonInfo` every minute;
  - `ActiveAgents` shows `paused-banner`.

## Result

Parser check (`node --experimental-strip-types`, now = 2026-12-02 15:00 +07):

```
isLimit true | normal error false
resetAt Wed Dec 02 2026 20:11:00 GMT+0700 (Indochina Time)
after reset time -> Thu Dec 03 2026 20:11:00 GMT+0700 (Indochina Time)
no time -> Wed Dec 02 2026 15:30:00 GMT+0700 (Indochina Time)
```

Gates:

```
pnpm -s typecheck   -> no errors
pnpm -s lint        -> exit 0
pnpm -s test        -> Tests  138 passed (138)
```

Not verified end to end: no real usage-limit run happened after the change, and no automated test covers criteria 2, 3 and 6. The user asked for no tests to be written.
