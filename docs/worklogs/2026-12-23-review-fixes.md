# Review of phase 3, and the fixes (2026-12-23)

Asked: review the system once more and find the bugs. Reading the code and reproducing each suspicion with fake agents found 11, most of them added on 2026-12-22. The earlier checks were green because no fake agent did these things. All are fixed; design 5.14, 5.16 and 5.20.

| # | Bug | Now | Checked by |
|---|---|---|---|
| 1 | Every file an acceptance command named was put back each round, the product itself included | only `protectedPaths` are put back; others are a box on the pull request | `stuck-check` B1, O1 |
| 2 | The same gate passing in repository A made its failure in B look like a regression, and undid B's round | checks are named per repository | unit |
| 3 | The watchdog ended developers doing well: a fast loop with fewer failures, a `grep` with no match, new code after green, one check hiding another, machine sleep | see 5.14 | unit, `watchdog-check` B3 |
| 4 | Proofs at intake: refused commands ran anyway, `$(…)` and `&` slipped through, an unwritten test counted as passing, a wrong command and an untried one as good | see 5.20 | unit, `watchdog-check` B4, B4b, B4c |
| 5 | A code review with no report counted as clear, or was judged by the old report; the same for QC | run again once, then a person | `stuck-check` B5, B5b, B5c |
| 6 | `(kiểm tay)` was overruled by a passing QC command | always the person's | `stuck-check` B6 |
| 7 | Going back could pick a round where the gate was already broken | only rounds where it passed | unit |
| 8 | With every criterion kept, QC ran for nothing and could cost a round | straight to the full pass | `stuck-check` B5b |
| 9 | Snapshot refs were never removed | hourly, for settled tasks | `stuck-check` B9 |
| 10 | A reopened task skipped the code review | fresh review state | `stuck-check` B10 |
| 11 | The code review could run on the developer's model | another model by default | `stuck-check` B11 |

Checks: typecheck and lint clean; unit 205 passed, 1 failed (`run-executor` stop test, as on master); `stuck-check` 39/39; `watchdog-check` 33/33; rescue, restart-resume, sweep and pr-review pass; `acceptance-check` 36/41 and `recovery-check` 20/25 with exactly the failing checks of b734278. `sweep-check` now turns the guard's timer off, because it moves the clock itself.

Not done: real Claude Code, Windows, and an end-to-end run of bug 2 with two repositories.
