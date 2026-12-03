# Linked .env values are masked everywhere Agent Fleet writes

**Status:** DONE

## Goal

Agents should prove model output with the local keys. Task c27072a5 stopped because its worktree had no `.env`. The keys may reach the code, through a `.env` named in the repository's `link` list, but their values must never leave the machine in Agent Fleet's own output: run logs, task documents, the pull request body, or git.

Not in scope: adding `.env` to gf-assistant-server's link list. That is a team.json change in gofind-method, done by Agent Fleet task 430b5712.

## Success criteria

- C1 A `.env` in the link list is copied into the worktree, so the code finds it.
- C2 The run log never holds a value from it, even when the agent prints the file. The value shows as `[redacted]`.
- C3 The pull request body and the task documents shown in the app never hold a value.
- C4 The `.env` is not committed to the pull request branch.
- C5 Gates pass.

## How

- `secret-mask.ts` reads every linked file whose name starts with `.env`. It keeps values of 8 characters or more; shorter values such as ports and flags are left alone.
- The values are read again before each run and when the team file loads. Every run event is masked before it is logged, sent to the app, or used for the run's fields.
- Task documents, the review and diagnosis text, and the pull request body are masked when Agent Fleet reads or writes them.
- The agent itself still sees the values in tool output during its session. That is the price of running real code with real keys, and it was already true for `pytest`.

## Result

C1–C4 (`node scripts/e2e/recovery-check.ts`). The fake developer prints the worktree's `.env` into its transcript:
```
PASS a linked .env reaches the worktree, but its values never reach the run log, the pull request or git — sawEnv=true inLog=false masked=true inBody=false committed=false
25/25 checks passed
```
The same run with the masking in `orchestrator.ts` and `task-coordinator.ts` stashed:
```
FAIL a linked .env reaches the worktree, but its values never reach the run log, the pull request or git — sawEnv=true inLog=true masked=false inBody=false committed=false
```
C4 holds because the repository ignores `.env`. In the e2e the seed `.gitignore` has it, as gf-assistant-server's does. A repository that does not ignore `.env` would commit it. Link `.env` only where it is ignored.

C5:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- pr-review-check 31/31 · epic-check 25/25 · restart-resume-check 3 PASS · team-file-check ran (8 lines).

## Follow-ups

- Agent Fleet does not check that a linked `.env` is git-ignored before it copies the file. Refusing such a link would close that gap.
- The PR Reviewer Worker builds a fix task's description from its review report without masking it.
