# Every layer must produce evidence that can fail: baseline acceptance, real path in the plan, commands as added checks, a sweep that waits

**Status:** DONE for Agent Fleet. The prompt changes (supervisor, planner, reviewer, diagnosis, rescue worker) are checked for their wording and wiring with fake agents, not yet against a real model. The `gf-fleet-task` skill in gofind-method changes through an Agent Fleet task (see Follow-ups).

## Goal

Three gf-assistant-server tasks failed on 2026-12-04, and the review found that every layer had followed its own procedure while none was asked for evidence that could fail:
- `d2e4adb7` (journey in RAG): its threshold "≥12 of J1–J14 answer" was already 14/14 before the change, because the eval's `answers` verdict only checks that a reply is not empty. Reading the 84 replies showed that none named the right next step, before or after the ingest. Guests stop at the login wall, and the answering worker has no knowledge tool. The planner wrote "any agent that reads `gofind` can answer" without tracing it. The reviewer added 12 hash and grep checks. Then the sweep stopped the developer while it waited for a 19-minute eval it had started in the background, and the Task Rescue Worker told the person the agent "had no keys or DB", while the run log showed it had used both.
- `0dc9bcb9` (law questions): the goal said "Never run --runs 3", the acceptance command was `--runs 3` (about 23 minutes, longer than the 15-minute check limit), and the reviewer then asked for `--runs 3` before and after. The sweep stopped three runs that were waiting for it.
- `94115a71` (dropped agent's failure note): the dev prompt said "Run them yourself before you finish" about the gates too. Claude Code refuses any command with the word `eval` in it, so the developer could not run `compileall … eval …`, and the goal checker failed the goal on gates the goal never named.

## Success criteria

- C1 Agent Fleet runs a task's acceptance commands on the code before the change, right after the readiness check. When one already passes there or runs past 15 minutes, the task goes to Needs input with the reason and the output, before any agent works on it. When they fail, the output is kept and shown to the developer and the reviewer. Fixing the task with `update_task` checks it again.
- C2 A goal that says not to run an acceptance command, or measures its result with a script under `eval/` or `scripts/` that no acceptance command runs, is refused at creation.
- C3 The planner traces each criterion through the code the product really runs (`## Real path`) and ends the plan with `## Blocking questions`. A plan with blocking questions stops the task in Needs input. A plan whose section says None goes on.
- C4 A reviewer's added check is a command that Agent Fleet runs itself on every later round, not a note the developer must satisfy. A line without a command, or with a new number, is dropped. The reviewer judges criteria on what the feature really produces.
- C5 The developer runs the acceptance commands but not the gates. The goal checker is told gates never decide the goal.
- C6 The sweep does not stop a run that started a background command (up to 60 minutes) or scheduled a wake-up (its delay plus 5 minutes, up to 60). It still stops a run that is really idle.
- C7 The diagnosis and the Task Rescue Worker get the developer's run log, and must back every claim about what the developer could or could not do with a line of it.
- C8 Models: the rescue writer and the fix-task writer use opus. The supervisor, planner and reviewer in gofind-method's `team.json` use opus (local change, like the developers' earlier).
- C9 Gates pass.

## Result

C1–C5, C7 (`node scripts/e2e/acceptance-check.ts`: real git and shell, fake agents):
```
PASS a goal asking for git or an exit code is refused when the task is created
PASS a goal that forbids an acceptance command, or measures with a script no acceptance command runs, is refused; one whose script is an acceptance command is not
PASS an acceptance command that already passes on the code before the change sends the task back to its author before any work starts — stage=needs-input note=Agent Fleet ran the acceptance commands on the code before the change
PASS an acceptance command that fails before the change lets the task through, and its output before the change is kept — stage=on-hold baseline=true
PASS the supervisor is told an acceptance command must check the content and fail before the change — 7 supervisor prompt(s)
PASS fixing a task sent back for its acceptance commands checks it again, and it waits in the queue once its command fails before the change — stage=on-hold note=clear
PASS an acceptance command that fails sends the work back even though the developer and the reviewer said it passed, and passes on the next round — stage=done devRounds=2 verification=[]
PASS the developer is told which commands Agent Fleet runs itself, to run the acceptance commands but not the gates, and that a background command may take up to 60 minutes
PASS checks run with UTF-8 output, so Vietnamese prints
PASS a gate that already fails at the base commit does not count against the task — []
PASS the pull request carries the real check output and the manual checks as boxes
PASS a failing repository gate sends the work back, and the task lands once it passes — stage=done devRounds=2
PASS the same failing checks three rounds in a row stop the loop well before the 20-round limit — stage=failed devRounds=3 repeats=2 reason=spec: None.
PASS a check the reviewer adds as a command becomes an acceptance command Agent Fleet runs itself; one with a new number and one without a command are dropped — stage=done acceptance=["node accept.mjs","node accept.mjs --anchor"]
PASS the reviewer judges criteria on what the feature really produces and writes added checks as commands
PASS a plan that finds the change never reaches the real path stops the task for a person before development — stage=needs-input
PASS a plan whose blocking questions say None does not stop the task
PASS the developer is pointed at the repository's own rules and asked for tests written from the acceptance criteria, kept in the repository
PASS the diagnosis gets the output Agent Fleet ran itself and the developer's run log, and must back every claim about the developer with a line of it — 1 diagnosis run(s), log 187 chars
PASS the task-writing guide uses the repository's own gf-fleet-task skill when it has one, and the general one otherwise
PASS the PR worker hands a pull request with unticked manual checks to a person, and merges once they are ticked — needs-human / would-merge
21/21 checks passed
```
C6 (`node scripts/e2e/sweep-check.ts`, fake clock):
```
[clock 08:25]   stopped=["Hangs every time idle 25m"]
[clock 08:40]   stopped=["Waits on a long eval idle 40m"]
PASS a run that scheduled a wake-up in 25 minutes is not stopped at 25 minutes idle, and is stopped once the wake-up time and its grace have passed — kept at 25=true stopped at 40=true
```
C7, rescue worker (`node scripts/e2e/rescue-check.ts`):
```
PASS the rescuer is given the developer's run log with every stopped task
20/20 checks passed
```
C8: the daemon reloaded `team.json` at 08:02:50Z: supervisor, planner, reviewer, deep-reviewer and all developers are `opus`.

C9:
- typecheck: all four packages Done · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · epic-check 25/25 · pr-review-check 31/31 · commit-identity-check 3/3 · restart-resume-check exit 0.

The Electron end-to-end suite (`pnpm e2e`, real Claude) was not run.

## Decisions

- The baseline runs in the supervisor's worktree, which is already a copy of the target branch with the repository's links and setup, so no extra worktree is made. It costs one run of each acceptance command per check.
- Every acceptance command must fail before the change. A "must not break" command that passes on old code belongs in the repository's gates, not in `acceptance`.
- Reviewer-added checks no longer become decisions in the goal, so the goal checker never asks the developer to paste their output. Agent Fleet runs them itself.
- The script lint only fires when the goal runs the script (`python … eval/x.py`, `node scripts/x.mjs`, `-m eval.x`). A goal that only names the file it changes is not affected.
- `GOAL_EVIDENCE_RULES` grew by one sentence, so a goal may be 200 characters shorter than before.

## Follow-ups

- gofind-method `gf-fleet-task` skill: acceptance commands that check content and fail before the change, under 15 minutes, a real-path line for "A reads B", no "never run X" next to an acceptance X. That repository changes through an Agent Fleet task, after PR #29 (`a69bbd2b`) merges.
- gofind-method `team.json`: commit the opus models for supervisor, planner and reviewer, now local only.
- Claude Code refuses any shell command containing the word `eval`, which hits gf-assistant-server's `eval/` folder. Worth reporting upstream.
- Tasks `d2e4adb7`, `0dc9bcb9`, `94115a71` stay failed and `91e8355c` stays blocked until a person decides; none were resumed.
