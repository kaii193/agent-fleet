# PR Reviewer, phase 1 (shadow mode) and the PRs tab

**Status:** DONE for phase 1. Nothing is written to GitHub yet.

## Goal

A reviewer for the person's own pull requests, separate from Agent Fleet's task flow, which ends at opening a PR. In phase 1 it only says what it would do: merge, block, or hand to a person. The person checks its judgement before it may act.

Decisions by the person:
- Squash merge, into the PR's own base branch.
- Only the person's own PRs, which includes the PRs Agent Fleet opens.
- No branch protection for now.
- PR size is not a rule.

The same change adds a PRs tab: "what finished today, and which PRs wait for me". On the board, the feature strip now shows only features still in progress.

Not in scope for phase 1: merging, commenting, labelling, opening issues, reproducing CI failures, and an automatic fix loop for fleet PRs.

## Success criteria

- C1 Every `AGENT_FLEET_PR_REVIEW_MINUTES` (default 5; 0 turns it off), the open pull requests of the `gh` user are listed for every registered repository. No model runs when nothing changed.
- C2 Rules that need no model:
  - a draft, or a PR labelled `wip` or `do-not-merge`, is skipped;
  - a conflict, or failing CI (named), blocks;
  - pending CI, or a mergeable state GitHub has not worked out yet, waits;
  - a PR touching `deploy/`, `.github/`, migrations, `openapi.yaml`, `ERD.md`, or auth/payments needs a person;
  - a PR on which no CI ran needs a person.
- C3 When CI passes or there is none, the reviewer agent reviews each head commit once:
  - Sonnet, `gf-review-diff`;
  - a worktree at the PR head, with no `pnpm install`;
  - the PR description passed as data.
  It writes a report with a `Summary:` line and a verdict. A new commit is reviewed again. At most one review runs at a time.
- C4 Nothing is written to GitHub, the review worktree is removed, and nothing is gathered into the local repository.
- C5 A PRs tab lists the open PRs with CI, decision, reasons and summary, and the PRs merged or closed in the last 7 days. A "today" line counts finished tasks, opened PRs and merges. There are "Review again" and "Check PRs now" buttons.

## Changes

- `pr-reviewer.ts`: the rules (`decide`, `protectedAreasOf`), state in `pr-reviews.json`, and review runs.
- `pr-source.ts`: `gh pr list --author @me`, `gh pr diff`, and `git fetch origin pull/N/head` (under the repository lock). For a PR whose mergeable state GitHub has not worked out yet, it asks `gh pr view` once.
- Orchestrator:
  - a `pr-review` run role (read tools, `Write`, `Skill`);
  - the worktree is built at the head commit, with no setup commands;
  - the finished run goes to the reviewer and is never gathered;
  - `listPullRequestReviews` and `reviewPullRequestsNow`.
- Task landings record `openedAt` and `settledAt`, so "today" and "merged" have real times.
- App:
  - a PRs tab (`PullRequestsView`), with a live update through the `pull-request-reviews-updated` notification;
  - the "PR review" run label;
  - the feature strip hides features that are done.

## Result

C1–C4 (`node scripts/e2e/pr-review-check.ts`: real git; fake GitHub source and fake Claude):
```
PASS a draft is skipped without a review — #6:blocked #5:needs-human #4:would-merge #3:waiting #2:blocked #1:skipped
PASS failing CI blocks and names the check, without a review
PASS pending CI waits without a review
PASS a clean pull request with a clear review would be squash-merged — ["Would squash-merge into main"]
PASS a pull request touching deploy/ needs a person even when the review is clear — ["Touches deploy/"]
PASS a blocking review blocks with its plain summary — ["Review: Có lỗi crash khi input rỗng."]
PASS the review runs in a worktree at the pull request's head commit, on the reviewer's model — …"model":"sonnet"…
PASS an unchanged commit is not reviewed again — 3 -> 3
PASS a new commit is reviewed again — 4 0001edce484ef18be96f26eb02a6b57a215866d4
PASS a pull request that is no longer open drops out
PASS review worktrees are removed and nothing is gathered into the repository — worktrees=0
PASS shadow mode only reads from GitHub — list,fetch,diff
PASS the review state is saved to pr-reviews.json
13/13 checks passed
```

The "nothing is gathered" half of that check is weak: the fake reviewer writes no change into the worktree, so a gather would move nothing either way.

The real `gh` source was run read-only against the person's repositories, with the rules applied and no model call:
```
mvp#1404 base=main ci=passing mergeable=MERGEABLE files=2 protected=[] -> reviewing
mvp#1403 base=main ci=passing mergeable=MERGEABLE files=7 protected=[] -> reviewing   (UNKNOWN before the gh pr view refresh)
gf-assistant-server#48 base=dev ci=failing(3 · Quét bảo mật) -> blocked: CI failing: 3 · Quét bảo mật
gf-assistant-server#47 base=dev ci=failing(3 · Quét bảo mật) protected=[database migrations] -> blocked
gofind-method: no open PRs of yours
gofind-brd#12 base=main ci=none -> reviewing
```

Gates:
```
typecheck: 0 errors
lint 0
      Tests  138 passed (138)
recovery-check 19/19 checks passed
epic-check 25/25 checks passed
```

C5: type-checked; checked in the running app after installing (see the hand-over).

## 0.1.13: the Workers team

The person asked to make it clear that the PR reviewer is the PR Reviewer Worker of a team called Workers.

- `getDaemonInfo` returns `workers`. Each entry has an id, a name, a team, a mode, an interval, the agent it reviews with, and a description.
- The Team tab has a Workers section with a PR Reviewer Worker card: shadow mode, every 5 min, and the agent it reviews with.
- The PRs tab header reads "Workers › PR Reviewer Worker · shadow mode".
- Its runs are labelled "PR Reviewer Worker".

First live results on 0.1.12, before this change:
- mvp#1404 was reviewed in 23 s for $0.22, and the reviewer decided it would merge. Summary: "Thay đổi đúng như mô tả, không thấy lỗi cần sửa: bàn phím không còn tự bật trên mobile và header đã gọn hơn."
- gf-assistant-server#47 and #48 are blocked by the "3 · Quét bảo mật" check.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, pr-review-check 13/13. Two existing fixtures, `app-state.test.ts` and `request-handlers.test.ts`, got `workers: []`.

## 0.1.14: Workers tab, per-worker settings and merge mode

The person asked for three things:
- a Workers view;
- choosing the repositories and the interval of each worker;
- letting the worker approve and merge by itself instead of waiting, tried on gofind-method only for now.

They also said a PR without CI should not wait for them: gofind-brd#12 was "Needs you" only because no CI ran.

Changes:
- `WorkerSettings`, kept in `state.json`, and saved with `saveWorkerSettings`. Each worker has:
  - on/off;
  - a mode, `shadow` or `merge`;
  - the repositories it watches;
  - an interval of 1–1440 minutes;
  - a review agent, which must be a review agent.
  Saving reschedules the worker at once, with no restart. The first settings come from `AGENT_FLEET_PR_REVIEW_MINUTES`, and cover every registered repository.
- In merge mode, a `would-merge` PR is merged with `gh pr merge <url> --squash --match-head-commit <reviewed sha> --subject "<title> (#n)" --body ""`. The branch is kept.
  - If GitHub refuses, the PR is blocked with the reason and not retried until "Review again".
  - Merged PRs stay in the list for 7 days.
- No CI is no longer a reason to wait for a person; the reason says the agent review is the only gate. Protected paths still wait for the person.
- App:
  - a Workers tab with a card per worker: on/off, mode, repositories, interval, review agent, last check, Save, Undo and Run now, plus a warning listing the repositories it will merge in;
  - the Workers section moved out of the Team tab;
  - the PRs tab names the worker's mode, and shows "Merged by worker".

```
PASS a pull request without CI and with a clear review would be merged, with the missing CI named
PASS worker settings refuse an unknown agent or repository — Unknown agent nobody | Project missing does not exist
PASS a refused merge blocks the pull request and is not retried on every check — Merging failed: Head branch was modified. Use Review again to retry. tries=2
PASS merge mode squash-merges a clear pull request at the reviewed commit, with the PR title as subject
PASS merge mode also merges a clear pull request without CI
PASS merge mode never merges what needs a person, is blocked, waits or is a draft
PASS a worker with no repositories chosen lists nothing, and keeps recent merges — #7:merged #4:merged
20/20 checks passed
```
`gh pr merge --help` confirms the `--squash`, `--match-head-commit`, `--subject` and `--body` flags.

`workerSettings` is optional in the state schema, so state files written before this change load exactly as before. The persistence tests caught that it had first been given a default.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, recovery-check 19/19.

## 0.1.15: a compact worker card, and the "landing" fix

- The worker card shows one summary line: team, name, on/off, mode, repositories, interval and last check. It has Run now and Configure; the settings form opens under Configure.
- Bug: task d312bf3f (mvp#1403) stayed "In progress · Landing" with its pull request open.
  - The daemon restarted for the 0.1.10 install right after the pull request was opened, before `finishLanding` ran.
  - `checkLandings` only finished a landing task once every pull request had merged, so the task stayed there.
  - It now finishes a landing task whose open pull requests do not wait for an auto-merge, which the fleet never uses. Such a task moves to Done on the next check.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, pr-review-check 20/20, recovery-check 19/19, restart-resume PASS.

## 0.1.16: worker activity, parallel reviews, and a "stopped" counter

The person asked to see what the worker is doing and when, and whether it can review more than one pull request at a time.

- The worker card shows what it is reviewing now ("Reviewing now (2/3): mvp#1403 · 41s, …"), or "Idle · up to N review(s) at a time".
- **Activity** opens a log kept in `pr-reviewer-activity.json` (the last 200 entries):
  - each check, with its repositories and the count of each decision;
  - each review start and finish, with its run, duration, cost and verdict;
  - each merge, and each refused merge.
- **Parallel reviews** is a worker setting, `maxParallelReviews`, of 1–16 (default 1). It is capped by the daemon's slot count, because reviews share slots with task runs.
- Bug found by the new check: a review run that had ended, but whose result was not yet recorded, counted as not running. A check in that window started the same commit again. The first run of the check started 6 reviews instead of 3. A review now counts as pending until its result is recorded. After a daemon restart, a review whose run is gone is cleared, so it runs again.
- The header's "failed" counter counted every failed run ever made: 2 old runs whose tasks were long done. It is replaced by "stopped", the number of tasks in the Stopped column.

```
PASS parallel reviews start up to the configured number at once — running at once=3, started=3
PASS the activity log records checks, review starts and finishes with duration, and merges — check,review-finished,review-started,merged,merge-failed
22/22 checks passed
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.

## 0.1.17: confirm before turning on auto-merge

Saving the worker in merge mode now asks first ("Turn on auto-merge?") when it would add repositories to auto-merge. The dialog lists exactly those repositories. Cancel saves nothing.

Checked in the built app against an isolated daemon (Configure → Merge → tick gf-assistant-server → Save):
```
dialog: Turn on auto-merge? … gf-assistant-server … Cancel · Allow auto-merge
after cancel, mode on daemon: shadow
```
With no repository ticked, Save goes through without a dialog, because nothing would be merged.

The person confirmed that the merges of mvp#1403 and #1404 were intended ("là cho tự merge rồi nên đừng quan tâm"). The worker was set back to the settings they had saved: merge mode, all four repositories, every 30 minutes.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.

## 0.1.21: failing PRs get an Agent Fleet fix task

The person asked: when a pull request's CI fails, create Agent Fleet tasks to fix it.

- In merge mode, a pull request blocked by failing CI gets an Agent Fleet task, "Fix CI on PR #n: <checks>", Quick workflow, P1, with `fixesPullRequest = { url, branch }`.
  - Its worktree starts at the tip of the pull request's branch, and its work is merged back into that branch. This reuses the code that merges a part into its feature branch. The push re-runs CI, the worker reviews the new commit, and it merges it if it is clear.
  - The description carries the failure log, read with `gh pr view --json statusCheckRollup` and `gh run view --log-failed`, as data. It ends with the lines that name each finding, for example `app/rolling_summary/store.py:53 B608`.
  - Rules in the description and the goal: fix the code; change nothing under `deploy/` or `.github/`; add no baseline, ignore or suppression.
  - There is one fix task per failing commit, at most 2 per pull request, and none while one is still running. Shadow mode creates none.
- The activity log has a "Fix task created" entry, and the pull request's reason says which task is fixing it.

The real log of gf-assistant-server#47 came out with all three findings, `app/rolling_summary/store.py:53/61/73 B608 hardcoded_sql_expressions`. That log also suggests regenerating the bandit baseline under `deploy/ci/`; the fix task forbids it.

```
PASS a pull request with failing CI gets an Agent Fleet fix task on its own branch, with the failure log — 1 task(s): Fix CI on PR #11: security scan · CI failing: security scan · Agent Fleet fix task t013-000 created
PASS the same failing commit does not get a second fix task — 1
PASS shadow mode creates no fix task — 1
25/25 checks passed
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, epic-check 25/25, recovery-check 19/19.

## 0.1.22: fix tasks have no goal

Both first fix tasks (gf-assistant-server#47 and #48) stopped with the code fixed and their unit tests passing. The goal checker failed them on evidence the developer cannot give:
- that nothing under `deploy/` changed, which needs git;
- a bandit run, which is not an allowed command;
- the whole list of findings and the whole test suite.

The real judge of a fix task is the pull request's CI, so fix tasks now have no goal:
- the developer fixes what the log names and proves it with its own unit tests;
- the reviewer reads the diff, so a change under `deploy/` would show up there;
- the merge into the pull request branch re-runs CI;
- if CI still fails, a second fix task is created (at most 2 per pull request).

The two stopped tasks were edited to drop their goal before their automatic retry.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, pr-review-check 25/25.

## 0.1.23: one evidence rule for every goal

The person asked for a common rule instead of fixing goals one by one, and asked who wrote the failing goal.

The goal was not written by an agent. It was text hard-coded in the PR Reviewer Worker. Goals come from three sources: Claude Desktop or the CLI through the `gf-fleet-task` skill, worker code, and the plan-based goal the daemon generates. Rules lived only in the skill and in the supervisor's readiness check, and the supervisor let this goal through.

There is now one enforcement point. `goalFor` passes every goal through `withEvidenceRules` before it reaches `/goal`, whatever its source. The rule tells the checker:
- count only what the session can show, through the allowed commands and by reading files;
- the developer cannot run git or tools outside its allowed commands, its successful commands print no exit code, and it has no real services;
- a part that needs a diff, an exit code, the full output, a forbidden tool or a real environment is judged by reading the code and the summary lines, and never alone makes the goal not met.

The rule is appended on the same line, in parentheses, so the `/goal` command keeps it. The supervisor check stays as a second layer.

```
PASS every goal handed to a developer carries the common evidence rules — 5 goal prompt(s)
20/20 checks passed
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, epic-check 25/25, pr-review-check 25/25, restart-resume PASS.

## 0.1.24: the worker decides on its own

The person: the worker must handle everything with its own agent, and they are not part of the loop. Changes:
- **An agent writes the fix task.** `fix-task-writer.ts` runs Claude (Sonnet, no tools) on the pull request title, branch, failing checks, changed files, failure log and the developer's allowed commands. It returns the title, description and goal, using the shared rules. If the writer fails, the standard text is used.
- **Deep review instead of waiting.** A pull request touching `deploy/`, CI config, migrations, contracts, auth or payments is reviewed by the deep reviewer (Opus), with extra instructions for those areas. If the review is clear and CI passed, it is merged like any other.
- **Conflicts are fixed.** A pull request that conflicts with its base gets "Resolve conflicts of PR #n with <base>": before the developer starts, the daemon merges `origin/<base>` into the worktree, and the developer resolves the markers. Its result goes back to the pull request branch.
- At most 3 fix tasks per pull request (was 2). After that the reason says "stopped after N fix tasks".

The first real loop, run on 0.1.21–0.1.23:
- gf-assistant-server#48: fix task → CI green → review clear → squash-merged into dev at 05:18Z.
- #47: the second fix task removed inline credentials from `tests/conftest.py`. After #48 merged into dev, #47 conflicts with dev, and GitHub runs no CI on it. The conflict task handles that case.

```
PASS a pull request touching deploy/ is reviewed by the deep reviewer and needs no person — {"reasons":["Would squash-merge into main after a deep review (touches deploy/)"],"model":"opus"}
PASS a pull request that conflicts with its base gets a task that merges the base in and resolves it — Resolve conflicts of PR #12 with main · … is resolving them
26/26 checks passed
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, recovery-check 20/20, epic-check 25/25.

## 0.1.26: say when a pull request cannot be fixed, and a custom date range

The person: a pull request the worker cannot fix must be reported. Their example is gf-assistant-server#47. After the conflict was resolved, `deploy/migration/build-sync.spec.mjs` failed with "con 4 migration chua sync". Fixing that means regenerating files under `deploy/`, which fix tasks must not touch.

- The fix-task writer first decides `canFix`. When the fix needs `deploy/` or `.github/`, a regenerated baseline or generated file under `deploy/`, a secret, a server or another repository, or a person's decision, it returns `canFix: false` with a short Vietnamese blocker. The worker then creates no task and sets the pull request to **Needs you** with that reason.
- After 3 fix tasks with CI still failing, the pull request also goes to **Needs you**.
- Both cases add a "Needs you" entry to the activity log. The app shows a Windows notification "PR cần bạn: <repo> #n" with the reason when a pull request newly needs the person.
- Every written fix task now ends with the fixed rules (no `deploy/` or `.github/` changes, no baselines or suppressions), whatever the writer produced.
- The time filter has **Active between…** with From and To dates. A task matches when any of its activity times falls within those days. The dates are remembered across reloads.

```
PASS a failure the worker agent cannot fix under the rules goes to Needs you with the reason, and no fix task is created
27/27 checks passed
custom 12/02..12/02 -> dec2-only,dec2-and-today
custom 11/01..11/30 -> nov
list rows: any time 22 | 12/02 only 17   (built app, live daemon)
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.
