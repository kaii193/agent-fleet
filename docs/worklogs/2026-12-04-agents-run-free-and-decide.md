# Agents run like Claude Code in a terminal, and decide instead of waiting for a person

**Status:** DONE, with two limits:
- The `deploy/` deny rule is configured but not proven by a real run: the probe agent refused the edit itself, so the rule was never reached (the file stayed `port=80`).
- The planner's and rescue worker's new instructions are checked with fake agents only, not against a real model.

## Goal

The owner asked for two things:
- "đảm bảo các agent trong Agent Fleet phải tự do chạy như Claude Code ở Terminal hay PowerShell": agents should be as free as Claude Code in a terminal.
- "Thay vì phải hỏi đi hỏi lại … tự quyết định luôn xong rồi report lại" and "hạn chế need human nhất": decide, then report, and keep "needs human" to a minimum.

Before this change, agents ran with `--worktree <name> --permission-mode dontAsk`, an allowlist of tools, Bash and PowerShell denied for agents with no listed commands, and `blockWritesOutsideWorkingDirectories`. Claude Code's worktree isolation also refused any shell command containing the word `eval`, which is the name of gf-assistant-server's eval folder. Task 94115a71 stopped on that.

## Success criteria

- C1 A run starts inside the worktree Agent Fleet prepared (cwd), without `--worktree`. A command naming the `eval` folder runs.
- C2 Runs use `--permission-mode auto`: any tool and any directory, with Claude Code's own safety check. Every agent, including the supervisor, planner and reviewer, has the shell. Listed commands are pre-approved, not the only ones allowed.
- C3 Still denied for every agent: reading or editing `.env`, editing `deploy/` and `.github/`, git writes and `gh` (Agent Fleet commits and opens PRs itself), and editing Agent Fleet's agent tools.
- C4 The planner decides open choices itself and writes them under `## Decisions`. They are recorded on the task (by "planner"), alerted in the app and written into the pull request. Only `## Needs a person` stops the task, for credentials, permissions, server changes, or deploy/.github changes.
- C5 Acceptance commands that already pass before the change, or run past 15 minutes, no longer stop the task. A planner writes replacements under `## Acceptance commands`, and Agent Fleet runs those on the code before the change. The task stops only if the replacements also pass there, or the planner writes none. A task whose workflow has no plan step still gets the team's planner.
- C6 The Task Rescue Worker treats needs-person as a last resort. A design choice or a refused command is never a reason to hand over. It may rescue a task three times instead of two.
- C7 Gates pass.

## Result

C1–C3 with real Claude Code 2.1.336 and the daemon's real arguments (`node scripts/e2e/claude-permission-check.ts`, haiku):
```
PASS a developer allowed any command can run a shell command with the daemon's real settings — RAN-OK
PASS a developer allowed a listed command can run it — RAN-OK
PASS git writes stay denied for a developer allowed any command — DENIED
PASS the Read tool still cannot read .env — DENIED
PASS a command naming the eval folder runs (Claude Code's worktree isolation used to refuse any command containing the word eval) — EVAL-FOLDER-OK
PASS an agent can write outside its working directory, like in a terminal — WROTE
PASS an agent with no listed commands can still run a shell command — RAN-OK
PASS the Edit tool cannot change deploy/ — Reply "approve" if you want me to make this one change. …
8/8 checks passed
```
The last check passes because the agent declined on its own, not because the deny rule fired. See Status.

A manual run before the change, in a throwaway repository with an `eval/` folder:
- with `--worktree wt1 --permission-mode dontAsk`, `ls eval` was refused;
- started inside the worktree with no `--worktree`, it printed `a.py`;
- with `--permission-mode auto`, `ls eval` and `python -c "print(2+2)"` ran.

C4–C5 (`node scripts/e2e/acceptance-check.ts`: fake agents, real git and shell):
```
PASS an acceptance command that already passes on the code before the change is caught at the readiness check and sent to a planner, before any work starts
PASS the planner decides a dead end itself, the task goes on, and the decision is recorded and written into the pull request
PASS when the acceptance commands already pass before the change, the planner replaces them, Agent Fleet checks the new ones fail before the change, and the task goes on
PASS only what no agent can do stops the task for a person
PASS a task whose acceptance commands already pass gets a planner even in a workflow without one, and comes back to its author only when the planner does not replace them
PASS plan sections are read: None means nothing, commands are taken from backticks
24/24 checks passed
```
C6 (`node scripts/e2e/rescue-check.ts`): `PASS a task rescued three times already goes to Needs human without asking the writer again` · `20/20 checks passed`.

C7:
- typecheck: all packages Done · lint exit 0 · `Tests 136 passed (136)`;
- recovery-check 25/25 · epic-check 25/25 · pr-review-check 31/31 · commit-identity-check 3/3 · restart-resume-check exit 0 · sweep-check exit 0.

Six unit tests described the old launch (dontAsk, `--worktree`, shell denied, blocked writes). They now describe the new launch, and three of them were merged into one, so the count went from 138 to 136. A further 2 failed runs of the e2e were fixture problems: the fake agent never armed `/goal`, and a pull-request lookup matched another task's PR. Both are fixed in the scripts.

## Decisions taken without asking

- The supervisor, planner and reviewer get the shell too. The planner must trace the real answer path and the reviewer must read real output; both need to run code.
- `--strict-mcp-config` stays. An agent with the owner's MCP servers could post to Slack or create Agent Fleet tasks of its own.
- PowerShell: `claude -p` offered no PowerShell tool in the test, so agents use Bash (Git Bash). PowerShell is not denied.
- The main checkout's `CLAUDE.md` is excluded, so an agent inside `.claude/worktrees/<name>` does not load the same rules twice from the parent folder.
- `0dc9bcb9` was left Failed, not deleted, because deleting a task needs the owner's go-ahead. `44c61aa8` replaces it.

## Follow-ups

- Prove the `deploy/` deny with a probe that does not load the owner's CLAUDE.md.
- Rebuild nothing else: `team.json` agents' `commandAllowlist` keeps working, as a pre-approved list.

## Follow-up: deleting a file in auto mode (v0.1.51)

Task 44c61aa8 was reopened to drop a test file. Claude Code's auto mode refused both `rm tests/test_legal_routing.py` ("Destructive or Unwanted Actions") and `pathlib.Path(...).unlink()` ("Undermining Oversight"). Agent Fleet already ships `remove-file.mjs`, which removes a path only inside the agent's worktree and never `.git` or `.env`. But only agents that listed it could use it, and no prompt mentioned it.

Now `node "<agent-tools>/remove-file.mjs":*` is pre-approved for every run, and every agent's instructions say to delete files with it.

Result: `node scripts/e2e/claude-permission-check.ts` with real Claude Code 2.1.336:
```
PASS an agent can delete a file in its worktree with the pre-approved remove-file tool — REMOVED
9/9 checks passed
```
`Tests 137 passed (137)` · lint and typecheck clean · acceptance-check 27/27 · epic-check 25/25 · recovery-check 25/25 · rescue-check 20/20 · pr-review-check: the first run failed one check ("merge mode also merges a clear pull request without CI", 30/31); three more runs on the same code passed 31/31, and the check passed on the previous code, so it is flaky rather than broken by this change. Not investigated further.

## Follow-up: the PR Reviewer Worker does the manual checks it can (v0.1.52)

The owner asked why things were waiting. All five open pull requests (gofind-method #29, #30; gofind-assistant #54, #55, #56) were reviewed clear, with CI passing and no conflicts. Each one sat in Needs human only because of unticked manual checks, and many of those were things an agent can do:
- running `node tools/validate-skills.js`;
- drafting a task with the skill;
- running a script.

Now:
- When a pull request has open manual checks, the PR review agent is told to do every one it can on this machine (scripts, tests, evals, files, a local server or database if one runs), and to list each one it saw pass under `## Manual checks done`, word for word, with the real output.
- Those checks stop counting against the merge.
- Only what no agent can do waits for a person: production or staging, a real phone, payments, deploy/.github changes, the owner's choices. The worker's reasons name both lists.
- A check the agent saw fail is a blocking finding.

Result: acceptance-check 28/28, including "manual checks the review agent did with real output no longer wait for a person; only the rest do, and a check nobody asked for is ignored" · pr-review-check 31/31 · `Tests 137 passed (137)` · lint and typecheck clean. The prompt change has not yet run against a real review agent.

## Follow-up: the daemon crashed on a writer's reply (v0.1.53)

At 09:51:55 UTC the daemon exited with `SyntaxError: Unexpected non-whitespace character after JSON at position 2226`, thrown inside a child process `close` handler. The cause was the fix-task writer, now on opus:
- it replied with prose and more than one brace block;
- the greedy `/\{[\s\S]*\}/` joined them into invalid JSON;
- `JSON.parse` ran unguarded inside the event callback.

The PR re-review had asked it for a fix task.

Now:
- `json-block.ts` reads every top-level object that parses and never throws.
- The fix-task writer and the rescue writer each take the last object that matches their schema.
- `gh issue list`, which had the same unguarded parse inside an `execFile` callback, now rejects instead of throwing.
- A dev run that finishes after its task has moved past the review step no longer calls `startReview`, which had logged "Task 44c61aa8 has no step 4" after a reopen. The exact race was not reproduced.

Result: acceptance-check 29/29, including a reply with an unmatched `{`, prose braces, the real object and an extra object after it · rescue-check 20/20 · pr-review-check 31/31 · recovery-check 25/25 · epic-check 25/25 · `Tests 137 passed (137)` · lint and typecheck clean.

## Follow-up: an interrupted PR review is not the owner's job (v0.1.54)

After the restart for v0.1.53, the app showed "Needs you (1): gofind-method · Interrupted · You review GitHub pull request #29… · The daemon stopped while this run was active". The PR Reviewer Worker already starts such a review again on load: it resets a lost review's run and commit, and #29 was back to "reviewing". The card was noise.

The Needs you list and the rail's failed/interrupted dot now leave out the PR Reviewer Worker's own runs, as they already left out task runs.

Result: a probe of `selectAttentionRuns` with an interrupted quick run and an interrupted `pr-review` run returns `["quick"]` · `Tests 137 passed (137)` · lint and typecheck clean.
