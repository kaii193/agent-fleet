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

## Preflight on the real repositories

`scripts/preflight.ts [repo…]` reads the team file from the running daemon. For each repository it creates a worktree exactly as an agent gets it (links plus the filtered `.env`) from `origin/<target>`, runs the developer's allowed commands, and removes the worktree. It does not call Claude. Run it before every daemon restart.

First run on the real repositories:

```
- gf-assistant-server @ origin/dev: `.venv/Scripts/python -m pytest` FAIL — no tests ran in 0.07s
```

This was a real finding. `dev` keeps no tests: per the repository's own rules, tests do not stay in the repository. pytest exits 5 with "collected 0 items". That is not a broken environment, but it would also have misled a diagnosis that compares against the base commit. `check-compare` now marks such a result "found no tests to run (not a failure of this code)", and preflight reports it as NO TESTS instead of FAIL:

```
- gf-assistant-server @ origin/dev: `.venv/Scripts/python -m pytest` NO TESTS (the branch keeps none) — no tests ran in 0.07s
- gofind-brd: skipped (no allowed check commands)
- gofind-method @ origin/main: `node tools/validate-skills.js` PASS
Preflight passed: agents will see a working repository.
```

mvp was not run: its checks (`pnpm lint`, `pnpm check`, `pnpm nx test`, `pnpm test:scripts`) are long, and no mvp task is waiting.

## Restarting a parked task keeps its review rounds

A person starting a task again now resets only `diagnosisCount` and `recovery`, not `reviewRound`. A task parked after 3 blocking reviews gets one more review, and if that still blocks, it goes straight to a diagnosis. Before, it repeated 3 more blind rounds. A recovery round still gives fresh review rounds.

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, recovery-check 6/6, epic-check 22/22, restart-resume-check PASS.

## Three more problems found once the e2e had a supervisor

The epic e2e had no Supervisor, so every task counted as checked. A check I added ("a feature needs no readiness check") passed even though the edit had not been applied, which made it decorative. A fake Supervisor (it answers needs-input for features and ready for parts) brought out three problems.

1. **A feature was readiness-checked like a task** (live case: `d46eea8d` "Findy trả lời đúng bước tiếp theo trong hành trình"). The Supervisor found the feature's summary too vague and parked it. Its parts, each checked and Ready, were then blocked because their feature was held. Fix: `check()` marks a feature as checked and never starts a readiness run for it, because each part is checked on its own. Without the fix: `FAIL a feature needs no readiness check of its own — isChecked=false`. With it: PASS.
2. **Holding a feature skipped parts still being checked.** Fix: holding a feature also sets `isHeld` on parts in `checking`, so they rest On hold when their check ends.
3. **Concurrent git operations on one repository.** Runs created and removed worktrees, fetched and pushed in the same `.git` at the same time. One e2e run in four hit `fatal: failed to read .git/worktrees/supervise-…/commondir` while removing a worktree, and an earlier run hit a failed `git fetch`. Fix: `repo-lock.ts` queues every worktree add/remove and every `landingGit` call per repository; worktree paths map to their repository. Agents and checks still run in parallel.

   ```
   before: 4 runs → 1 with reportError (worktree remove / fetch race)
   after:  epic run 1–5: 23/23 checks passed reportErrors=0
   ```

Two of the failures along the way were my own fake again: it took any title ending in "feature" for a feature, and it counted the Supervisor's run as the part "starting".

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, recovery-check 6/6, restart-resume-check PASS.
