# Acceptance loop: Agent Fleet runs the gates and acceptance commands itself, loops up to 20 rounds, and stops bad goals early

**Status:** DONE for Agent Fleet. The repositories' gates and the 20-round setting go into gofind-method's `team.json` through an Agent Fleet task (see Follow-ups). The new task-detail lines were type-checked, not clicked in the app.

## Goal

Task `c27072a5` (journey anchor) was Done and its PR #53 merged, yet nobody had checked the feature for real:
- the developer wrote "did not run `scripts/check_journey_anchor.py` (needs the real embedding)" without trying it, although `.env` was linked and it could run any command;
- the task itself had moved the real-embedding check to "manual checks when merging", and the dev prompt allowed "when a check needs real services, say so and do not count it as a failure";
- the goal checker and the reviewer judged only the agent's words and the code;
- the PR Reviewer Worker merged it with the manual checks undone;
- gf-assistant-server's CI runs no tests, and `dev` now has a failing test (`test_frozen_base_module_matches_commit_1402376`).

A test run by hand showed an unattended agent can run the real-embedding script (after `PYTHONIOENCODING=utf-8`) and can spot that it reads the anchor from `_stage_step`, not the block the model receives. The person starts and sets up the project themselves, so agents do not start servers.

## Success criteria

- C1 Before each review, Agent Fleet runs the repository's gates and the task's acceptance commands itself in the worktrees, with the real `.env` and UTF-8 output. A failure sends the work back, whatever the developer and the reviewer said.
- C2 A gate that fails the same way at the base commit is an existing failure and does not count against the task.
- C3 The developer is told which commands Agent Fleet will run; the reviewer judges each criterion against their real output, on the code path the product really uses.
- C4 The reviewer may add checks that prove an existing criterion (`## Added checks`); they reach the next round. One with a new number is dropped.
- C5 The loop runs up to 20 rounds by default (a repository can set 1–30), and stops after the same failing checks three rounds in a row.
- C6 The pull request carries the real check output and the manual checks as unticked boxes; the PR Reviewer Worker hands a pull request with an unticked manual check to a person and merges once every box is ticked.
- C7 A goal asking for a git command, an exit code, the whole suite or the full output is refused at creation; a rescue rewrite that grows the goal by more than 300 characters or asks for such evidence is refused; the supervisor's readiness check flags contradicting criteria, core behaviour pushed to manual checks, and model-driven tasks without an acceptance command.
- C8 The dev prompt no longer lets a check needing real services be skipped: a service the `.env` keys reach counts as reachable.
- C9 Gates pass.

## Result

C1–C7 (`node scripts/e2e/acceptance-check.ts`: real git, fake agents, real shell commands):
```
PASS a goal asking for git or an exit code is refused when the task is created
PASS an acceptance command that fails sends the work back even though the developer and the reviewer said it passed, and passes on the next round — stage=done devRounds=2 verification=[]
PASS the developer is told which commands Agent Fleet will run itself
PASS checks run with UTF-8 output, so Vietnamese prints
PASS a gate that already fails at the base commit does not count against the task
PASS the pull request carries the real check output and the manual checks as boxes — ## Manual checks for the person merging | - [ ] Try it on a real phone | - [ ] Try it once against the running server | ## Checks Agent Fleet ran itself
PASS a failing repository gate sends the work back, and the task lands once it passes — stage=done devRounds=2
PASS the same failing checks three rounds in a row stop the loop well before the 20-round limit — stage=failed devRounds=3 repeats=2
PASS a check the reviewer adds is recorded and reaches the developer; one with a new number is dropped — evaluator:Added check: Show the anchor read from the block the model really receives
PASS the PR worker hands a pull request with unticked manual checks to a person, and merges once they are ticked — needs-human / would-merge
10/10 checks passed
```
C7, rescue guard (`node scripts/e2e/rescue-check.ts`):
```
PASS a rewrite that grows the goal by more than 300 characters, or asks for git, is refused
19/19 checks passed
```
The proposed gf-assistant-server gates, run by hand on `dev` at `9cba344`: `compileall` exit 0, `ruff --config deploy/ci/ruff-blocking.toml` "All checks passed!", `pytest -q` "1 failed, 561 passed, 21 deselected, 1 xfailed" (the failing test is the frozen-base-module one). C2 exists for exactly this.

C9:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · pr-review-check 31/31 · epic-check 25/25 · commit-identity-check 3/3 · restart-resume-check 4 PASS · sweep-check exit 0.

The first run of rescue-check and restart-resume-check failed with "is not iterable": their seeded tasks had no `acceptance`. Real state is parsed with a default of `[]`; the fixtures now set it.

## Follow-ups

- gofind-method `agent-fleet/team.json`: add `gates` for gf-assistant-server (`.venv/Scripts/python -m compileall -q app eval scripts`, `.venv/Scripts/python -m ruff check --config deploy/ci/ruff-blocking.toml app eval scripts`, `.venv/Scripts/python -m pytest -q`), raise `reviewRounds` from 2 to 20, and teach `gf-fleet-task` the `acceptance` field. That repository changes through an Agent Fleet task.
- mvp gates are not set yet: read its CI first.
- Fix or remove `test_frozen_base_module_matches_commit_1402376` on gf-assistant-server `dev`.
