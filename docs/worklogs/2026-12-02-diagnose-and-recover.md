# Diagnose and recover before a task stops

**Status:** DONE in code, verified with a real-git e2e. It goes live with the next daemon restart.

## Goal

A task that runs out of goal checks, review rounds or landing attempts used to stop on hold, after repeating the same approach. Before stopping, the task now finds out why it failed. It fixes code problems and merge conflicts by itself. For problems outside its code it stops with the real cause.

## Not in scope

- Crashes of a run (`failRetryably`). These keep the existing single automatic retry.
- Giving agents more permissions, such as running migrations. That is the user's decision.

## Success criteria

1. A task never stops for "goal not met", "review still blocking" or "landing failed" without a diagnosis first. The limit is 2 diagnoses per task, reset when a person starts it again.
2. Before diagnosing, the daemon runs the developer's allowed checks twice: in the task's worktree, and in a fresh worktree at the base commit with the same environment. The comparison is written to `check-evidence.md`.
3. Diagnosis `code` or `conflict`: the developer runs again in the same worktree, following the diagnosis's "Next approach", with fresh goal rounds (and fresh review rounds after a review failure).
4. Diagnosis `environment` or `spec`: the task stops with that verdict and the diagnosis summary. No extra developer round is spent.
5. Landing conflict into a feature branch: the daemon merges the integration branch into the worktree and leaves the conflict markers. The developer resolves them, and landing is retried.
6. Gates and the existing e2e checks still pass.

## Changes

- `check-compare.ts`: runs the allowed commands through `bash -c` (`sh` elsewhere), keeps the output tail, and writes the comparison as markdown.
- `RunRole` gains `diagnose`. Its tools are read, Write, Skill and the developer's allowed commands.
- `Task` gains `diagnosisCount`, `diagnosisNote` and `recovery` (`{ kind, reason, runId }`).
- Coordinator:
  - `recoverOrPark` replaces the three parks;
  - `startDiagnosis` and `finishDiagnosis` run the diagnosis and act on its last line `Diagnosis: code|conflict|environment|spec`;
  - `startRecoveryRound` starts the developer again;
  - landing recovery retries `complete`.
- Orchestrator: `compareChecks` uses a temporary worktree at `run.baseCommit` and removes it afterwards; `prepareConflictResolution` merges the integration branch into the worktree with `mergeForResolution` and moves the run's base to the integration tip.

## Result

`node scripts/e2e/recovery-check.ts` uses a real bare remote, real worktrees and real checks (`node -e` fails when `broken.flag` exists), with a fake claude:

```
PASS the evidence compares the worktree with the base commit
PASS a code failure is diagnosed, fixed with a new approach and lands — done diag=1
PASS an environment failure stops with the diagnosis and no extra dev round — on-hold devRuns=1 note="…Diagnosis: environment — …"
PASS a merge conflict into the feature branch is diagnosed and resolved — part one
PASS the feature branch keeps both sides of the conflict — "one\ntwo"
PASS the feature still ends in one pull request
6/6 checks passed
```

Along the way the e2e failed three times, each time because of my own fake, not the daemon:

1. A regex cut the `C:` path.
2. The parts ran sequentially because the slots were full, so no conflict happened.
3. The fake matched "conflict markers" in the prompt's own instructions.

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, epic-check 22/22, restart-resume-check PASS.
