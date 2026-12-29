# A stopped task's old result no longer holds a newer, cleared pull request

Date: 2026-12-29 · Status: DONE

## Goal
A pull request whose newest commit is reviewed clear and green in CI is not held by the blocking result its task got on older work.

## Success criteria
- V1: task stopped with a blocking result, newer commit, CI passing, review clear: the worker merges.
- V2: the merge is still held when the commit is the one the task pushed, when that commit is not known, when the task is still at work, when no agent checked the task, when no CI ran, or when the review blocks.
- V3: the task's other reasons (criteria not run again, manual checks, changed old tests) still hold the merge.

## Decisions and trade-offs
- The owner approved loosening this one condition.
- Only the reason `not-reviewed` is dropped, and only for a blocking result. A task nobody checked still waits for a person.
- The agent review of the pull request judges the diff; it does not run each criterion again. A criterion whose own rerun failed still holds the merge.

## Result
```
outdated-task-verdict.test.ts   8 passed (new; with the change removed, the first one fails)
vitest (whole repository)       1747 passed, 5 timed out at 5 s while agents were running on the machine
the 3 files of those 5          passed when run again on their own
typecheck, lint                 clean
```
