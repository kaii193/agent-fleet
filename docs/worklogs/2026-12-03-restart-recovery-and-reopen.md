# A restart keeps an unfinished recovery, and Done tasks can be reopened

**Status:** DONE. The Reopen box and the menu item were checked through their logic, not clicked in the running app.

## Goal

**1. Restart bug.** Task 06088b9f (#49) reached Done with its goal not met:
- 07:41:24 the dev fix round ended "not-met" after 11 rounds, so a diagnosis started at 07:41:51;
- 07:41:56 the 0.1.29 install restarted the daemon;
- `markInterruptedTasks` cleared the task's `recovery` and requeued it at its current step, which was Review;
- the review was clear, so the task went to Done.

A fix round cut off the same way also went straight to a new review.

**2. Reopen.** When a person finds a Done task not really done, the app offered only Archive and Delete. Reopen sends the task back to its developer with a note, then through review again, and updates the same pull request.

Not in scope:
- reopening a task that landed locally, has a merged pull request, or has pull requests in several repositories. These are refused with a reason; a new task is the way.
- an MCP tool for Reopen.

## Success criteria

- C1 A restart during a diagnosis runs the diagnosis again (without using up a diagnosis); a restart during a fix round runs the fix round again. Neither moves on to review.
- C2 A Done task with one open pull request in its main repository can be reopened with a note. It goes back to Develop, the developer's prompt carries the note, and the developer starts from the pull request's branch.
- C3 The reopened task is reviewed again (the reviewer gets the note) and lands into the same pull request's branch. No new pull request is opened.
- C4 Reopen is refused without a note, for a task that is not done, and once its pull request is merged. The menu shows "Reopen…" only when it is allowed.
- C5 The PR Reviewer Worker does not merge a pull request while a task that fixes it, or a reopened task on it, is still open. Without this, a reopened task's pull request could be merged before the fix lands.
- C6 Gates: typecheck, lint, tests and the task e2e checks pass.

## Result

C1 (`node scripts/e2e/restart-resume-check.ts`):
```
interrupted-diagnosis -> started=diagnose stage=developing diagnosisCount=1 recovery=goal
PASS a diagnosis cut off by a restart runs again instead of moving on to the review
interrupted-fix -> started=dev stage=developing reviewRound=1
PASS a fix round cut off by a restart runs again before any new review
```
The same check with `task-coordinator.ts` stashed (the fix removed):
```
interrupted-diagnosis -> started=nothing stage=backlog diagnosisCount=1 recovery=none
FAIL a diagnosis cut off by a restart must run again
interrupted-fix -> started=nothing stage=backlog reviewRound=1
FAIL a fix round cut off by a restart must run again
```

C2–C4 (`node scripts/e2e/recovery-check.ts`, real git, fake gh):
```
PASS Reopen is refused without a note, for a task that is not done, and once its pull request is merged — Say what is still not done | Task t003-… is failed, not done | The pull request https://fake.invalid/pr/1 is already merged, so the task cannot be reopened; create a new task for what is still missing
PASS Reopen sends a done task back to its developer with the note — developing note="The database check still fails on CI; add the missing fix."
PASS the reopened work starts on the pull request's branch and the developer and reviewer both get the note — {"devStartedOnPullRequest":true,"devSawNote":true,"reviewSawNote":true}
PASS a reopened task is reviewed again and updates the same pull request instead of opening a new one — done branch=feat/needs-environment-before-review-t004-000 files=.gitignore,env-feature.txt,reopen-fix.txt,shared.txt landings=https://fake.invalid/pr/4:open,feat/needs-environment-before-review-t004-000--…:merged prs=4->4
24/24 checks passed
```
C4, menu (`buildTaskMenu` and `canReopen` called from a scratch script):
```
reopen    | menu has Reopen…: true  | done, one open PR in the main repository
no reopen | menu has Reopen…: false | done, PR merged
no reopen | menu has Reopen…: false | done, landed locally without a PR
no reopen | menu has Reopen…: false | done, open PR in another repository
no reopen | menu has Reopen…: false | done, two open PRs
no reopen | menu has Reopen…: false | stopped with an open PR
no reopen | menu has Reopen…: false | done, no Develop step
```

C5 (`node scripts/e2e/pr-review-check.ts`):
```
PASS merge mode does not merge a pull request while a task that fixes it is still open — would-merge fix stages=reviewing merges=…/pull/4,…/pull/7
28/28 checks passed
```
The same check with `pr-reviewer.ts` stashed:
```
FAIL merge mode does not merge a pull request while a task that fixes it is still open — merged fix stages=reviewing merges=…/pull/4,…/pull/7,…/pull/11
```

C6:
- typecheck exit 0 · lint exit 0 · `Test Files 14 passed (14)`, `Tests 138 passed (138)`;
- epic-check 25/25 · sweep-check exit 0.

## How Reopen works

- It reuses the pull-request fix path that the PR Reviewer Worker already runs: the task gets `fixesPullRequest` pointing at its own open pull request. Its dev run starts at the tip of that branch, and landing merges the work back into it.
- The original pull request landing is kept on the task, so "Open pull request" still works.
- The note is stored as `reopenNote`. It goes into the developer's prompt and the reviewer's prompt.
- Reopen in the app: right-click shows "Reopen…", which opens the task. The details show a "What is still not done?" box with a Reopen button.

## Follow-ups

- A person can still merge the pull request by hand while a reopened task runs. The landing then merges into a branch that is already merged.
- The install-when-idle script has a gap between its idle check and stopping the daemon. That gap is how this restart cut a diagnosis off; with this fix the diagnosis now resumes, but the gap remains.
