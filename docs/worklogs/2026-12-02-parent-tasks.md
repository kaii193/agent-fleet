# Parent tasks: one integration branch, one pull request per feature

**Status:** DONE for daemon and MCP, verified with a real-git e2e. The UI comes in a separate commit.

## Goal

The parts of one feature, created as separate tasks, each opened its own pull request into `dev`. A dependent task waited for a person to merge the previous one.

Now a parent task owns an integration branch. Its sub-tasks merge into that branch, and dependents start at once. When every part is merged, the parent runs the developer and a deep review on the whole branch, then opens a single pull request.

## Not in scope

- UI: progress on the parent card and grouping on the board are the next commit.
- Resolving merge conflicts with an agent: a conflicting sub-task is parked at its step with the conflicted files named.
- Parents spanning several repositories. A sub-task's work in another repository still lands by its own PR.

## Success criteria

1. A sub-task of a parent never opens its own pull request. Its branch is merged into the integration branch, and the integration branch is pushed to GitHub.
2. A dependent sub-task starts as soon as the earlier one is merged into the integration branch, from that branch, with no person involved.
3. The parent opens exactly one pull request into the target branch, after every sub-task is merged and its deep review is clear. The PR lists the sub-tasks.
4. A task without a parent behaves as before.
5. Branches are easy to follow:
   - the integration branch is pushed when the parent is created;
   - each sub-task is pushed as `<integration>--<sub-task>-<id>`;
   - each sub-task lands as its own merge commit.
6. Typecheck, lint and tests pass.

## Changes

- `Task.parentId` and `Task.integrationBranch`, in shared types, the state schema, request handlers and the protocol.
- Coordinator:
  - validates parents: must exist, must have an integration branch, same repository, not started yet; branch name valid and unique;
  - keeps `parent.dependsOn` equal to its children;
  - refuses to delete a parent that still has children;
  - drops the plan step for a parent;
  - names branches;
  - lists sub-tasks in the PR body.
- Orchestrator:
  - creates the integration branch when the parent is created;
  - sub-task runs start from the integration branch;
  - parent runs start from the integration tip, diffed against the merge-base with the target;
  - sub-tasks land through `mergeIntoBranch`, which uses `--no-ff`, retries when the push races, and aborts on conflict.
- `ensureRemoteBranch` tolerates a branch created at the same moment by a parallel run. The first e2e run caught that race.
- Scheduler: a parent with no children never starts.
- MCP: `create_task` takes `integration_branch` and `parent`; `update_task` takes `parent`. Task summaries show both.
- The gofind-method skill `gf-fleet-task` gained a section telling Desktop to group related tasks in one repository under a parent. This change is uncommitted, because that repository is on `main`.

## Result

`node scripts/e2e/epic-check.ts` uses a real bare remote, real git worktrees, fake gh and a fake claude:

```
PASS parent depends on all three sub-tasks
PASS a task without an integration branch refuses sub-tasks
PASS no sub-task opened a pull request
PASS every sub-task is done with its landing merged into the integration branch
PASS each sub-task branch is pushed with a name under the feature
PASS each sub-task appears as its own merge commit on the integration branch — 3 merges
PASS integration branch holds all three sub-tasks' files
PASS a dependent sub-task starts from the integration branch with the earlier sub-task's work — ["add-multiply.txt","add-negate.txt"]
PASS the parent skipped the plan step — ["dev","review"]
PASS the parent's dev run sees every sub-task's work
PASS the parent was deep-reviewed before landing
PASS exactly one pull request for the feature, from the integration branch into dev — ["feat/calc-ops -> dev"]
PASS the feature pull request lists its sub-tasks
PASS the parent waits for a person to merge
PASS a task without a parent still opens its own pull request into dev
15/15 checks passed
```

Gates:

```
pnpm -s typecheck -> no errors
pnpm -s lint      -> exit 0
pnpm -s test      -> Tests  138 passed (138)
```

The first e2e run failed 8 of 15 checks. Two sub-tasks raced to create the integration branch, and the loser failed. That run is what led to the `ensureRemoteBranch` fix and to creating the branch when the parent is created.

## Follow-up: a restart no longer spends a retry

**Problem.** A daemon restart used to count an interrupted task as a failure. Task 9c433910 had already used its one retry during the usage-limit episode, so the restart parked it On hold, and its 7 dependents (the new parent among them) were held with it.

**Fix.** `markInterruptedTasks` now puts the task back at the same step. It goes to Queued, or to On hold if it was held, with `isChecked` set and `retryCount` unchanged. This is the same path the usage-limit pause uses.

**Check.** `node scripts/e2e/restart-resume-check.ts`, run with and without the fix:

```
with the fix:
interrupted-dev -> stage=backlog retryCount=1 stepIndex=2 isChecked=true isHeld=false
interrupted-held -> stage=on-hold retryCount=1 stepIndex=1
PASS a restart puts interrupted tasks back at their step without spending a retry

without the fix (task-coordinator.ts stashed):
interrupted-dev -> stage=on-hold retryCount=1 stepIndex=2 isChecked=false isHeld=true
FAIL
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## UI: parent tasks on the board and in the task modal

**Criteria:**
1. A parent card shows a `Feature` chip, its integration branch and "x/y parts merged". It does not show a long "After …" list.
2. A sub-task card shows "Part of <feature>". When done, it reads "Merged into the feature branch", never "PR open".
3. The parent's modal lists every part with its stage and branch, and each part opens on click.
4. A sub-task's modal links back to its parent and names the branch it merges into.

**Result** (a read-only check against the real daemon after `pnpm -s build`):

```
{"features":["feat/findy-memory · 2/9 parts merged"],"partOf":9}
Feature parts · 2/9 merged into feat/findy-memory
Done    Worker bộ nhớ có mốc còn sống… feat/worker-bo-nho-co-moc-con-song-log-giam-s-0772fef2
On hold Khách hỏi Findy nhớ gì và bảo Findy quên ngay trong chat
…
```

The screenshots match all four criteria. The sub-task modal shows "Part of Findy nhớ khách… · merges into feat/findy-memory, no pull request of its own".

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## Follow-up: the reviewer no longer blocks on checks only a person can run

**Problem.** The deep review of 9c433910 blocked for 3 rounds. One of its two findings was "no evidence from a real environment": Postgres, a real model, JWTs and a real web client. The developer runs unattended and can never produce that evidence. The task was parked, and the parent and the 6 dependent parts were held with it. That contradicts the rule that the only gate needing a person is merging the pull request.

**Fix.**
- The review prompt now says that the developer runs unattended. The reviewer blocks only on problems the developer can fix in code. Checks that need a real environment, services, credentials or a person go under `## Manual checks for the person merging` and never block.
- When a person starts a parked task again, it gets fresh review rounds (`reviewRound: 0`).

**The other finding, fixed by hand.** 9c433910's work was developed on the old `dev`, before the integration branch existed, so it added `tests/conftest.py` again (an add/add conflict).
- I committed its work in its worktree and merged `origin/feat/findy-memory` into it.
- I resolved the conflict with the integration branch's version, which already has the same `setdefault` line plus the fixtures.
- Full suite in that worktree: `170 passed in 5.44s`.

**Gates:** typecheck clean, lint exit 0, `Tests 138 passed (138)`, epic-check 15/15, restart-resume-check PASS.

## UI: tell features apart from standalone tasks

**Criteria:**
1. Every card of a feature (the parent and its parts) has a left border in that feature's colour. Standalone tasks have none.
2. A part shows a chip with the feature's name, in the same colour.
3. A filter on the Tasks tab offers All tasks, Standalone tasks, and one option per feature. It applies to both Board and List.
4. The List view has a Feature column.
5. When a filter matches nothing, the tab says "No tasks match this filter", not "No tasks yet".

**Result** (a read-only check against the real daemon after `pnpm -s build`):

```
{"tags":9,"bordered":10,"cards":10,"options":["All tasks","Standalone tasks","Feature: Findy nhớ khách: bộ nhớ dài hạn qua các cuộc chat"]}
standalone filter cards: 0 | No tasks match this filter.
feature filter list rows: 10
```

The screenshots of the board and the filtered list match criteria 1–4.

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## Follow-up: feature parts skip planning and use the regular reviewer

**Why.** Every part of a feature was planned on its own, by the Architect for high risk or the Planner for medium, both on Opus. The description Desktop writes is already plan-shaped: end state, constraints, "Done when", and a pytest goal. The parent deep-reviews the whole branch before the single pull request.

**Change.** A part whose mode is `auto` runs the medium-risk workflow (Standard) with the plan step removed. That means develop with its goal loop, then the regular Reviewer. Its own risk label is kept for display, and the workflow name says "no plan (feature part)". The parent is unchanged: develop on the whole branch, then the Deep reviewer.

**Check.** `node scripts/e2e/epic-check.ts`. One part is now high risk, and the fake team has a regular Reviewer:

```
PASS nobody planned: neither the parent nor any part — ["dev","review"]
PASS a high-risk part runs develop then the regular reviewer, without planning — [{"role":"dev","agentId":"dev",…},{"role":"review","agentId":"reviewer",…}]
PASS the parent keeps the deep reviewer — [{"role":"dev",…},{"role":"review","agentId":"deep",…}]
17/17 checks passed
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, restart-resume-check PASS.

## Follow-up: holding a feature, real .env in every worktree, no simulated environments

**What the user asked for.**
- A feature On hold must not have parts running.
- Tests run against the real environment, for every repository.
- No simulated environments: use each project's existing tests. When the real environment is not there, the check does not fail the task.

**Changes.**
- Hold (commit `c5c0c76`):
  - holding a parent also holds its queued parts;
  - the scheduler never starts a part whose feature is held;
  - the board puts a feature card in In progress while any of its parts runs, with the label "parts in progress", or "holds after the running parts" when it is held.
- `.env`:
  - every worktree gets a copy of the repository's `.env` when the repository has one and git ignores it. It is copied, not linked, because a file cannot be a junction and a copy cannot write back.
  - each `claude` run gets the permission rules `deny: ["Read(**/.env)", "Edit(**/.env)"]`;
  - the developer prompt says to let the code load `.env` and never read, print or copy it.
- Developer prompt: verify with the repository's existing tests and commands; never build fake services or simulated environments; real services that are not reachable are reported, not counted as failure.

**Checks.**
- A real `claude -p --model haiku` run in a scratch folder with a fake `.env`, using the same deny rules:

  ```
  TOOL_RESULT error  <tool_use_error>File is in a directory that is denied by your permission settings.</tool_use_error>
  TOOL_RESULT error  Permission to read C:\Users\DRT-PD3\AppData\Local\Temp\af-deny-check\.env has been denied.
  TOOL_RESULT  1	hello
  ```

  Read and Grep on `.env` were refused. The other file read normally, and the fake secret was not in the reply.
- `node scripts/e2e/epic-check.ts`:

  ```
  PASS holding a feature also holds its queued parts — on-hold held=true
  PASS a part whose feature is On hold never starts — backlog
  PASS every agent worktree has the repository's .env — 9/9
  PASS .env is never committed to a pushed branch
  21/21 checks passed
  ```

**Gates:** typecheck clean, lint exit 0, `Tests 138 passed (138)`, restart-resume-check PASS.

## Follow-up: a Features strip, and one part no longer holds the whole feature

**User feedback.**
- The feature card in the lanes was confusing: it does no work itself but sat in In progress.
- "phải thiết kế dễ dùng" — the design has to be easy to use.

**Bug found while checking drag behaviour.** Holding one part also held the feature, because the feature depends on every part. Holding the feature then held all its other queued parts. The same happened when a part was parked automatically (`holdQueuedDependents`).

**Changes.**
- Fix:
  - `holdTogether` no longer requires a feature to be held with its part;
  - `holdQueuedDependents` skips features;
  - the app's `holdGroupFor` leaves features out.

  A feature still never starts before all its parts are done, so it does not need to be held.
- UI:
  - features leave the lanes and get a strip above the board: title, progress bar "x/y merged", a status sentence, counts of running, waiting, on hold and stopped parts, the integration branch, and buttons;
  - "Start feature" (or "Restart stopped parts") starts the feature with every part that is On hold or Stopped;
  - "Hold feature" holds it and its queued parts;
  - "Open PR" appears once the single pull request exists;
  - a click on the strip opens the feature with its parts.

**Checks.**
- `node scripts/e2e/epic-check.ts`:

  ```
  PASS holding one part leaves its feature and the other parts queued — part=on-hold feature=backlog other=backlog
  PASS holding a feature also holds its queued parts — on-hold held=true
  22/22 checks passed
  ```

- A read-only check against the real app:

  ```
  {"strip":1,"status":"Parts in progress","buttons":["Hold feature"],"featureCardsInLanes":0,"cards":10}
  ```

  The dark and light screenshots show the strip above the lanes with "4/10 merged", and no feature card inside the lanes.

**Gates:** typecheck clean, lint exit 0, `Tests 138 passed (138)`.

## Fix: the copied .env broke the test suite in worktrees

**Symptom.** Task 9b2b5913 stopped: "Goal not met after 11 check rounds". The full suite reported `26 failed, 227 passed` with `FileNotFoundError` on `\data\domain\openapi.yaml`.

**Cause (my change in `a90bab0`).** gf-assistant-server's `.env` is written for docker. `BUSINESS_DIR`, `AGENTS_DIR` and `RENDER_TYPES_PATH` point at container paths (`/data/...`), which do not exist on this machine. In the same worktree:

```
with the copied .env:  26 failed, 227 passed in 3.45s
without .env:          253 passed in 2.73s
```

The task's code was fine. It was parked because of the environment I put there.

**Fix.** When `.env` is copied into a worktree, `dropMissingAbsolutePaths` removes the variables whose value is an absolute path that does not exist on this machine. Every other variable is kept: database, Redis, LLM endpoints and keys.

**Check** (the real `.env`; only key names are printed):

```
kept 68 of 71 | removed: BUSINESS_DIR, AGENTS_DIR, RENDER_TYPES_PATH
253 passed in 3.14s   (the same worktree, with the filtered .env)
```

**Gates:** typecheck clean, lint exit 0, `Tests 138 passed (138)`, epic-check 22/22.
