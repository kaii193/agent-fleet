# A failed acceptance command still holds the merge

Date: 2026-12-29 · Status: DONE

## Goal
Once the old blocking result of a stopped task is dropped for a newer commit, an acceptance command that last failed must still hold the merge: CI does not run it again.

## Decision
`reasonsWithoutVerdictOf` adds a reason when the task's last checks failed on an acceptance command, or when nothing says which check failed. It adds one too when the task has acceptance commands and no recorded checks: the rescue worker clears the record when it replaces a failed command, so the new command has not run. A failed gate alone adds none, because CI runs the gates on the newer commit.

## Result
```
fix-pr-28.test.ts, outdated-*.test.ts, *merge*.test.ts   162 passed (after the review fix)
vitest (whole repository)                             1829 passed, 7 timed out at 5 s on a busy machine
the 7 files of those, run on their own                49 passed
typecheck, lint                                       clean
```
