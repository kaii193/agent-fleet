# Stop at the pull request, and let a task pick its target branch

Status: DONE on sandboxes (fake gh, local bare remote). Real GitHub not exercised.

## Goal
The user asked for no auto-merge: the flow ends when the PR is open, and a person merges. Each repository has a target branch, and mvp allows both `main` and `dev`:
- mvp: `main` by default, `dev` also allowed;
- gf-assistant-server: `dev`;
- gofind-brd and gofind-method: `main`.

Not in scope:
- real GitHub pushes, which need the user's go-ahead for the first one;
- changes to repository CI;
- the `pr-auto-merge` mode. It stays available, but no GoFind repository uses it.

## Success criteria
1. With `landing: "pr"`, a task is `done` once its PR is open, and the PR does not auto-merge.
2. A task that depends on it stays in the backlog until that PR is merged, then sees the merged code.
3. A PR closed without merging marks the task failed, and its dependents stay in the backlog.
4. The PR body starts with `Closes #N` for the task's source issue and `Refs #N` for issues named in the title or description.
5. A task with `targetBranch: "dev"` bases its worktree on `origin/dev` and opens its PR against `dev`. A branch the repository does not allow is refused when the task is created.
6. The supervisor sends a task back as needs-input when the repository's PR rules require an issue link and the task names none.
7. Typecheck, lint and tests pass.

## Changes
- `task-coordinator.ts`:
  - `land()` writes `pr-body.md` (issue links, then the proof) and finishes the task unless an auto-merge PR is pending;
  - `checkLandings` keeps watching done tasks with open PRs, clears the note once merged, and fails a task whose PR was closed;
  - the supervisor prompt carries the issue-link rule.
- `task-scheduler.ts`: a dependency is ready only when it is done and every landing is merged or local.
- Target branch:
  - `RepositorySettings.allowedTargetBranches`, `Task.targetBranch`, and `TaskDraftParams.targetBranch` (optional over the pipe; defaults to null);
  - the orchestrator validates the branch on create and update, then uses it for both the fetch base and the PR base;
  - MCP `create_task` / `update_task` take `target_branch`;
  - the app's New task form has a "Target branch" field.
- `scripts/e2e/landing-check.mjs`: exercises the `pr` mode with main + dev, a merged dependency, and a closed PR.

## Result
Criteria 1–5: `scripts/e2e/landing-check.mjs`, with real agents (sonnet), a local bare remote that has `main` and `dev`, and `scripts/e2e/fake-gh.mjs`. The repository is set to `landing: "pr"`, `targetBranch: "main"`, `allowedTargetBranches: ["dev"]`.
```
target branch release refused: createTask failed: Target branch release is not allowed for this repository; allowed: main, dev
T4 negate (PR closed) -> done · feat/add-negate-a-57d3c75a open autoMerge=false https://fake.invalid/pr/1 Waiting for a person to merge
closed T4 negate (PR closed)'s PR without merging (as the person): https://fake.invalid/pr/1
T4 negate (PR closed) -> failed · … closed · The pull request https://fake.invalid/pr/1 was closed without merging
T5 abs (needs T4) -> backlog                                   (never left the backlog)
T1 multiply -> done · feat/add-multiply-a-b-d01b874d open autoMerge=false https://fake.invalid/pr/2 Waiting for a person to merge
T1 done with its PR open for 30s; T2 stage meanwhile: backlog
merged T1's PR by hand (as the person): https://fake.invalid/pr/2 -> main
T1 multiply -> done · … merged autoMerge=false https://fake.invalid/pr/2      (note cleared)
T2 square -> checking
T3 rename (high) -> done · refactor/rename-add-to-sum-083bea4c open autoMerge=false https://fake.invalid/pr/3 Waiting for a person to merge
merged T3 rename (high)'s PR by hand (as the person): https://fake.invalid/pr/3 -> dev
origin/main log: bbb… feat(calc): add square function built on multiply · feat(calc): add multiply function · init
origin/dev log:  1335df4 refactor(calc): rename add to sum · 1ec497b init
calc.mjs on origin/main: … export function square(a) { return multiply(a, a); }
PR #1 feat/add-negate-a-57d3c75a -> main state=CLOSED autoMerge=false
PR #2 feat/add-multiply-a-b-d01b874d -> main state=MERGED autoMerge=false body starts: Refs #42 |  | # Proof: Add multiply(a, b)
PR #3 refactor/rename-add-to-sum-083bea4c -> dev state=MERGED autoMerge=false body starts: # Proof: Rename add to sum
PR #4 feat/add-square-a-built-on-multiply-9094244f -> main state=MERGED autoMerge=false
run worktrees left: 0
```
The run did not cover `Closes #N` for a task imported from an issue. That path builds on `task.source`, which the issue importer sets; it was not run end to end here.

Criterion 6: `scripts/e2e/issue-link-rule-check.mjs`. The sandbox repository has a `pull_request` workflow that requires `closes|fixes|refs #N` in the PR body. Real supervisor (sonnet). The first run without a team file had no supervisor agent, so readiness was skipped. That was a setup error, and the script now loads a team with a supervisor.
```
without issue -> needs-input · The PR must link a GitHub issue (CI requires "closes/fixes/refs #N" in the PR body) and the task names none; the task author must add the issue number.
with #7 -> developing · Clear, file-checkable outcome … and it names issue #7; the PR body must include "Closes #7" to pass the issue-link CI check.
```

Criterion 7:
```
typecheck=0
lint=0
 Test Files  14 passed (14)
      Tests  138 passed (138)
```

## Deferred / risks
- No real GitHub push yet. The first real PR in mvp needs the user's go-ahead.
- mvp's `pr-validation.yml` runs only for PRs to `main` and `develop`, not `dev`. PRs to `dev` get no title, branch or issue checks from CI. That is a CI change, which is a boundary, so it is not done here.
- A PR whose CI fails stays open. The task is already `done`, and no agent fixes CI failures.
- A task that fails because its PR was closed leaves its dependents in the backlog. A person has to resubmit the failed task or edit the dependents.
- The issue-link rule depends on the supervisor reading the CI files. It is a prompt rule, not a parser.
