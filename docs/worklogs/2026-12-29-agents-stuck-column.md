# Tasks the agents are stuck on leave Needs you

Date: 2026-12-29 · Status: DONE

## Goal
Needs you holds only what a person decides or does. Work the agents could not finish has its own place, and a fix task that a newer one replaced goes away by itself.

## Success criteria
- A1: a task stopped as `stalled`, `oscillating` or `budget` is in the column "Agent chưa sửa được", is not counted as needing the person and is not announced.
- A2: a pull request with a conflict, failing CI or a blocking review, whose newest fix task ended or got stuck, is there too.
- A3: a stop because of the task's own criteria, an open question, a permission or a person's Stop stays in Needs you.
- A4: a stopped fix task closes once a newer task fixes the same pull request. One a person stopped, and the task that opened the pull request, stay.

## Decisions
- The column shows only when it holds something, so the board keeps four columns most of the time.
- The task keeps `needsPerson` as its plain reason; only the board and the counts change, so tasks already stopped move without a state change.
- Closing a replaced fix task keeps its developer worktree, because unfinished work may be only there.
- The pull request comment and the activity list still use the words for "needs a person" on such a pull request.

## Result
```
vitest (whole repository)          1721 passed
not-needed-check                   35/35 (C9 is new)
needs-you-only-real-work-check     20 passed
column-info-check                  71 passed
needs-you-card-check               78 passed
board-layout-check                 77/77
rescue-gave-up-check               37/37
reviewed-test-change-check         42 passed
setup-gate-check                   60/60
typecheck, lint                    clean
```
- setup-gate-check gave 59/60 once while three other checks ran beside it, and 60/60 on its own.
- The new column was not looked at in a real window yet; the layout check runs on a board without a stuck task.

## Title in English
The other column titles are English, so this one is now "Agents stuck" on the board, on the Pull requests page and in the README. The criteria above keep the first title.
