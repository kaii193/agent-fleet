# Pass a stopped step, and a plain summary of why a task stopped

**Status:** DONE in code and e2e. The UI has not been looked at in the running app yet; it ships in 0.1.2.

## Goal

1. A person can let a Stopped task move on: the stopped step counts as done and the task continues to its next step (review, then the pull request), instead of only being able to run the step again.
2. A Stopped task explains itself in one or two short Vietnamese sentences (what went wrong, what to do), written by the diagnosis agent that already reads the failure, so there is no extra agent run.

Not in scope: an MCP tool for Pass, and summaries for stops that have no diagnosis (a crashed run, a failed readiness check). Those keep the existing short text.

## Success criteria

- C1 `passTask` on a Stopped task moves it past its step without rerunning that step, and it ends in a pull request.
- C2 The pull request body lists each passed step with the reason it had stopped.
- C3 A diagnosis's `Summary:` line is stored on the task and shown on the card and in the detail view, with the full reason folded under "Technical details".
- C4 The check for C1 fails when the step is not skipped.
- C5 typecheck, lint, unit tests and the coordinator e2e checks pass.

## Changes

- Task gets `failureSummary` and `passedSteps` (state defaults: `null`, `[]`).
- `TaskCoordinator.passStoppedStep`: Plan → continue at Develop with the default repository order; Develop → the next repository batch, or the next step; Review (also during a fix round) → the next step; a stop while opening the pull request → tries the pull request again. Tasks that stopped before their workflow began have no step to pass and get an error that says to start them instead.
- The diagnosis prompt now ends with `Summary:`, `Needed:` and `Diagnosis:` lines. A new diagnosis, a crash, a stop by a person, Resume and the automatic retry all clear the old summary.
- The pull request body gets a "Steps a person passed without them succeeding" section and says to check them before merging.
- App: a **Pass this step** button next to **Resume** in the task detail, with a confirmation. The card shows the summary first; without a summary it shows the old Needed/cause text.
- MCP `get_task` returns `failureSummary`, and the task's status line prefers it.

## Result

C1–C3 (`node scripts/e2e/recovery-check.ts`, real git, fake claude):
```
PASS a stopped task shows the diagnosis's plain summary — "Máy chưa bật database nên chưa chạy được kiểm tra; bật database rồi chạy lại."
PASS Pass moves a stopped task past its step to a pull request without rerunning the step — done landings=open devRuns=1->1
PASS the pull request lists the step a person passed and why — ## Steps a person passed without them succeeding
12/12 checks passed
```

C4, with the `progressPast` spread removed from `passStoppedStep`:
```
FAIL Pass moves a stopped task past its step to a pull request without rerunning the step — failed landings= devRuns=1->2
```

C5:
```
typecheck: 0 errors
lint 0
      Tests  138 passed (138)
epic-check: 25/25 checks passed
restart-resume-check: PASS a restart puts interrupted tasks back at their step without spending a retry
sweep-check: exit 0
recovery-check: 12/12 checks passed
```
