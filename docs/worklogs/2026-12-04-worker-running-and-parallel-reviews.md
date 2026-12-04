# Workers show when they are running, and the PR worker reviews several pull requests at once

**Status:** DONE. The chip and the disabled button were type-checked; they were not clicked in the running app.

## Goal

The person could press Run now again and again while a worker was already busy, and the PR Reviewer Worker reviewed only one pull request at a time (its saved setting was 1).

## Success criteria

- C1 A worker that is checking shows a Running chip, and its Run now button reads "Running…" and is disabled until the check ends. The PR worker also counts as running while every review slot is busy. A second Run now never starts a second check.
- C2 The PR worker reviews up to 3 pull requests at once by default, still capped by the run slots it shares with tasks.
- C3 Gates pass.

## Result

C1 (`node scripts/e2e/rescue-check.ts`):
```
PASS a running worker says so, a second Run now does not start another check, and it clears when done — during=true after=false
18/18 checks passed
```
The first version also refused Run now on the daemon side while a check ran. That broke "Run now waits for the check already running" (10 checks failed), so it was removed: `poll()` already shares one check between callers.

C2: the default is `DEFAULT_PARALLEL_REVIEWS = 3`. It applies only when the worker has no saved setting, so the live setting was raised from 1 to 3 through `saveWorkerSettings` after installing.

C3:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · pr-review-check 31/31 · epic-check 25/25 · restart-resume-check 4 PASS.
