# A failed acceptance command still holds the merge

Date: 2026-12-29 · Status: DONE

## Goal
Once the old blocking result of a stopped task is dropped for a newer commit, an acceptance command that last failed must still hold the merge: CI does not run it again.

## Decision
`reasonsWithoutVerdictOf` adds a reason when the task's last checks failed on an acceptance command, or when nothing says which check failed. A failed gate alone adds none, because CI runs the gates on the newer commit.

## Result
```
fix-pr-28.test.ts and outdated-task-verdict.test.ts   13 passed
vitest (whole repository)                             1829 passed, 7 timed out at 5 s on a busy machine
the 7 files of those, run on their own                49 passed
typecheck, lint                                       clean
```
