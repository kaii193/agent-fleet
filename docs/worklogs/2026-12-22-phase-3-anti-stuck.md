# Phase 3: a task finishes, or stops early with a report

**Status:** DONE in code and checks, with fake agents, on Linux. Not yet run on Windows, nor with real Claude Code: whether `/goal` lets a developer stop on `Goal: blocked`, and whether `-p --resume` works in a worktree (so `resumeSessions` stays off by default). Design: `docs/design/phase-3-finish-or-stop.md`.

## Goal

A task that cannot finish used to keep going: the retry layers multiplied (recovery reset the review rounds, every retry and rescue reset the diagnoses), the only no-progress check compared the names of failing gate commands, and nothing capped a task as a whole. After this change every task ends Done, stopped early with a report a person can act on, or stopped at intake, within a budget no layer resets. Developer agents keep their freedom inside the worktree: everything here observes from outside after each round.

## Success criteria

- C1 A task has a budget (rounds, hours, cost) that retries, diagnoses, rescues and starts never reset; over it the task stops for a person, and a person's Start grants 4 more rounds.
- C2 After each round the daemon records the round (diff hash, files, failure fingerprints, passing gates, criteria met and not met, snapshot, hand-over) and judges it: progress only for a newly met criterion or a failure never seen before.
- C3 Rounds without progress escalate: narrow to one criterion, then another model, then one diagnosis, then a stop. Going back to an earlier state stops as oscillating.
- C4 A developer's `Goal: blocked — environment|permission|spec: …` ends the run with no diagnosis; the task waits and retries on its own.
- C5 A gate failing for a passing reason (`ECONNREFUSED`, 429) is run again; one failing for a reason no code change fixes stops the task.
- C6 Every early stop writes `stop.md` and is not retried by the sweep; the Task Rescue Worker leaves stops that wait for a person.
- C7 The acceptance commands are run on the target branch at intake: one that cannot run stops the task; one that already passes is recorded for the developer and the verifier, and the task is not sent back.
- C8 Each round gets `rounds.md` (facts) and writes `handoff.md` (notes); the verifier reads neither.
- C9 A "Ready when" check fails → its start command runs → the round goes on; still failing → the task stops before any developer runs.
- C10 A gate that passed earlier and fails now puts the code back to the best earlier round.
- C11 Questions never stop a running task: both kinds are assumptions in the pull request; a high-impact one is a box the person ticks before merging.
- C12 Of two tasks changing the same contract or migration, the later waits for the earlier.
- C13 `policy: "shadow"` only writes what it would do.
- C14 Gates pass; no e2e check that passed before fails now.

## Decisions and trade-offs

- **Stop before the handover, not after** (the user, 2026-12-22): only intake stops a task for a person (a service not ready, an acceptance command that cannot run). Once running, a stall, oscillation or exhausted budget opens a draft pull request with what is left; `Goal: blocked`, a dead service or a refused command waits and retries every 15 minutes, 8 times, then asks a person; questions never stop the work and become boxes on the pull request. Work that cannot land as a pull request of its own (local landing, sub-tasks, pull request fixes) still stops for a person at its budget.

- The acceptance probe does not send back a task whose command already passes: the 2026-12-07 decision ("intake never sends a task back") stands. It is recorded as `todayCheck` instead.
- Stall and oscillation stops leave `needsPerson` empty, so the Task Rescue Worker may still act on them in merge mode, within the same budget. Budget, blocked, environment, permission, probe and question stops wait for a person.
- Collisions are read from each round's diff, not from the plan. A database per task is not built; migrations are exclusive paths instead.
- Only gates count as stable checks for restoring a snapshot: acceptance commands are run by the verifier agent.
- `policy` defaults to `enforce`, as the user asked for the whole design at once rather than the shadow-first roll-out; `shadow` exists for a careful roll-out per repository.
- The acceptance probe runs the real commands once more at intake; `probeAcceptance: false` turns it off for repositories whose acceptance commands are slow or call a paid model.

## How to verify

```bash
pnpm typecheck
pnpm lint
pnpm test
node scripts/e2e/stuck-check.ts
node scripts/e2e/acceptance-check.ts
node scripts/e2e/rescue-check.ts
node scripts/e2e/recovery-check.ts
node scripts/e2e/restart-resume-check.ts
```

## Result

Run on Linux with Node 24.23.0 and pnpm 11.18.0.

C1–C13 (`node scripts/e2e/stuck-check.ts`, real git, fake agents, real shell commands):
```
PASS T4 an acceptance command that already passes on the target branch is recorded for the developer and the verifier, and the task is not sent back
PASS T5 an acceptance command that cannot run here stops the task at intake, for a person, with a stop report
PASS T1 a developer that never changes the worktree is stopped as stalled after one diagnosis, long before the round limit, with a stop report and no automatic retry — devRounds=5
PASS T1b the ladder runs before the stop: after the first round without progress the next works on one criterion, after the second it runs on the escalation model
PASS T2 a developer that goes back to an earlier state is stopped as oscillating
PASS T3 a developer reporting `Goal: blocked` goes to a person after that one run, with no diagnosis
PASS T6 a task that keeps making progress still stops at its budget, for a person, with what it spent
PASS T8 a "Ready when" check that fails is fixed by its start command before the developer runs
PASS T8b a service that never becomes ready stops the task before any developer runs, as an environment problem for a person
PASS T7 a gate failing once with ECONNREFUSED is run again and passes; the round is not counted against the task
PASS T9 a round that breaks a gate which passed before is put back to the best earlier state, and the next round is told why
PASS T10 one round without progress narrows the next round to one criterion; progress resets the ladder and the task finishes
PASS T11 a high-impact question stops the task before it lands, for a person; a low-impact one is recorded as an assumption
PASS shadow policy writes what it would do and lets the old limits decide
PASS each round's context file carries the facts and the older rounds' ruled-out notes, and the ledger sees each hand-over
PASS T6b a person's Start after a budget stop grants 4 more rounds without resetting what was spent, and the task finishes
PASS T11b answering the question lets the task land with the answer recorded
PASS collision: the later of two tasks changing the same contract waits for the earlier one, then goes on
18/18 checks passed (after the 2026-12-22 decision: T1, T2 and T6c open draft pull requests; T3 waits and retries; T8b stops at intake; T11 lists both questions in the pull request)
```

Unit tests (`packages/daemon/test/anti-stuck.test.ts`: fingerprints, the judge, snapshots on a real repository, the classifier, blocked and question lines, round context, stop report, collision paths, the default settings): 17 passed.

C14:
- `pnpm typecheck`: no errors. `pnpm lint`: no warnings.
- `pnpm test`: 161 passed, 1 failed. The failure, `run-executor.test.ts > stop kills the agent and every process it started`, fails the same way on `master` here (`npx vitest run packages/daemon/test/run-executor.test.ts` on master: `1 failed | 6 passed`); it kills a Windows process tree.
- E2E, this branch against `master`, same machine:

| Script | master | this branch |
|---|---|---|
| `acceptance-check.ts` | 33/41 | 33/41, the same 8 failing |
| `recovery-check.ts` | 20/25 | 20/25, the same 5 failing |
| `rescue-check.ts` | 21/21 | 21/21 |
| `restart-resume-check.ts` | all PASS | all PASS |
| `epic-check.ts` | ENOENT `fake-prs.json` | the same |

The failures on `master` predate this change (the acceptance loop moved to the verifier agent; the scripts still expect the daemon to run acceptance commands). They are left as they are.

## Addendum: a task that runs is not stopped (N1–N7)

Asked: how is it guaranteed that a stuck agent does not leave its task stuck? It was not: the judge only sees a run once it ends, the sweep only ends silent runs, and a busy agent repeating the same failure could run for hours. Added (design doc, "Criteria: a task that runs is not stopped" and 5.14):

- Watchdog inside a developer run (`run-watchdog.ts`): same failing call 5 times, 30 minutes without a change, 90 minutes of work, out of turns, out of the task's hours, silent 20 minutes. The run ends as a round without progress (`Run.watchdog`, `LedgerRound.stuckRun`), the task goes on in a new session that is told what the stuck run did. Waiting for a background command does not count.
- Guard on its own one-minute timer (`orchestrator.ts` `guard`): runs the watchdog, ends silent runs and tries tasks whose `nextAttemptAt` has come, whether or not the sweep is on.
- Restart safety: each run records its agent's `pid` and `spawnedAt`; a restarted daemon ends an agent the old one left running, checking the process's start time so a reused number is left alone (`process-tree.ts` `processStartedAt`).
- Measuring N1: `shared/src/handover.ts` `personWaitOf` gives every wait for a person a code; `node scripts/handover-report.ts` counts them and fails on a code not allowed.
- N7: `templates/github/agent-fleet-person-todos.yml`, a check that fails while a box under "Cần người làm" is unticked.

Checks:
- `pnpm typecheck`, `pnpm lint`: clean. `pnpm test`: 173 passed, 1 failed (the same `run-executor` test as on master). New: `run-watchdog.test.ts` (9), `handover.test.ts` (3).
- `scripts/e2e/watchdog-check.ts`: 10/10 (W1 repeating, W1b snapshot of the half-written file, W2 no progress, W3 silent with the sweep off, W4 and W4b waiting for its own background command is not ended, W6 retry by the guard, W7 orphaned agent ended and a reused number left alone, W8 shadow, W9 out of turns).
- `stuck-check.ts` 18/18, `rescue-check.ts` 21/21, `restart-resume-check.ts` and `sweep-check.ts` pass, `acceptance-check.ts` 33/41 and `recovery-check.ts` 20/25 as on master.
- Not run on Windows: `processStartedAt` uses PowerShell `Get-Process` there.

## Addendum: the handover gate

The handover point is intake: past it, no person is needed until the pull request. Intake now also checks (`handover-gate.ts`): a criterion under "Done when:" or a goal (R1), landing by pull request for a task's own work (R7), the Task Rescue Worker on in merge mode (R8), the developer allowed to run every acceptance command (R9). A task that fails one stops at intake as `not-ready` with a `stop.md`; Start sends it through intake again. Intake checks now run even when the team has no supervisor. `antiStuck.handoverGate: false` turns the gate off for a repository.

E2E scripts that test other things and use local landing or no Task Rescue Worker set `handoverGate: false` (stuck, watchdog phases A–D, acceptance, epic, recovery, sweep, pr-review). Checks: unit 177 passed, 1 failed (the same `run-executor` test); `handover-gate.test.ts` 4; `watchdog-check.ts` 15/15 with G1–G5; `stuck-check` 18/18; `rescue-check` 21/21; `pr-review-check` 33/33; `restart-resume-check` and `sweep-check` pass; `acceptance-check` 33/41 and `recovery-check` 20/25 as before; `epic-check` stops at the same missing `fake-prs.json`.

## Addendum: changing code without getting closer

The watchdog counted any change in the worktree as progress, so a developer guessing (each change different, nothing better) ran until the budget. Added (design 5.15): a `no-result` clock (45 minutes after a check failed with no check getting better; changed files do not reset it) and in-run `oscillating` (back to an earlier version twice); between rounds, a second round in a row with only new failures is no progress. On churn: back to the best earlier round, new session, diagnosis first with what was tried read from the runs' events (`tried.ts`); a spec diagnosis opens a draft with the question, an environment or permission one waits and retries; a draft that met some criteria splits what is left into a held task. Tool output summaries now keep their end, where test runners print their counts.

`recovery-check.ts`: the missing-permission check now expects wait-and-retry, as decided on 2026-12-22. `acceptance-check.ts`: the repeated-goal check reads `diagnosesUsed`, since a draft resets `diagnosisCount`. Checks: unit 184 passed, 1 failed (the same); `watchdog-check` 20/20 (W10, W11, W13 new); `stuck-check` 20/20 (T6d split, T12 spec draft); acceptance 33/41 and recovery 20/25 with the same failing checks as before; rescue, restart-resume, sweep, pr-review pass.

## Addendum: what "done" means

Done meant "the verifier said Đạt". Now (design 5.16): Agent Fleet reruns the command the verifier gives for each passed criterion (pass = strong, fail = not met, none = a box for the person); runs the acceptance commands itself after each round, putting back an acceptance script the developer changed; lists changed existing tests, CI, fixtures and added fakes as boxes; stops at intake a request with outcomes no criterion covers (supervisor `Uncovered:`); merges on its own only with every proof rerun. After merging it records whether a person added commits (head vs the last commit Agent Fleet pushed) and reopenings; the sweep reports both for 7 days. Tool-output summaries and `fake-gh.mjs` (`headRefOid`, empty squash) changed for this.

Checks: unit 188 passed, 1 failed (the same); `stuck-check` 25/25 (O1 yardstick put back, O2 QC command fails on rerun, O3 existing test changed, O4 weak proof box, O5 merged as is vs changed by a person); `watchdog-check` 21/21 (G6 uncovered request); `acceptance-check` 36/41, three of master's failing checks now pass (the daemon runs the acceptance commands again), the five left are among master's; `recovery-check` 20/25 as before; rescue, restart-resume, sweep, pr-review pass.

## Addendum: problems with the task itself, at intake

A spec problem found mid-run could only end as a draft with a question, after the person was gone. Now (design 5.17) the supervisor reviews the task at intake (`Spec:` problems as questions) and plans one proof command per criterion (`Proof n:`); the commands run on the target branch with the acceptance probe and must fail there. Problems, criteria with no proof (unless marked `(kiểm tay)`), proofs that already pass or cannot run stop the task at intake in one `stop.md`. The plan goes to the developer and to QC. Editing a task stopped at intake sends it through intake again. Spec problems found after handover are recorded and counted in the sweep. Step 3 of the proposal (planner at intake) is left for later. Also put back the design doc's "6. Data and settings changes" heading, lost in the 5.16 edit.

Checks: unit 190 passed, 1 failed (the same); `watchdog-check` 27/27 (G7 spec problem, G8 proof already passes, G9 no proof unless kiểm tay, G10 proof fails as it should, G11 edit re-runs intake, G12 developer gets the plan); `stuck-check` 26/26 (O6 escape counted); acceptance 36/41 and recovery 20/25 as before; rescue, restart-resume, sweep, pr-review pass.

## Addendum: intake in the chat, and acceptance on QC's own files

The person had to wait for the supervisor after creating a task, then come back for `stop.md`. Now (design 5.18) Claude does the supervisor's review in the chat with the person, every criterion must state its proof, and the new MCP tool `check_task` runs Agent Fleet's own intake on the draft (gate, services, proofs on the target branch) without creating anything. `create_task` with the returned `checked` skips the supervisor. Acceptance stays with QC, as the person asked: QC grades each criterion against its Proof on a file of its own output, and a criterion passed without a file is not met (`requireProofFiles`). The daemon does not judge content. The flow picture shows the gate in the chat and QC grading on files.

Checks: unit 192 passed, 1 failed (the same); `watchdog-check` 29/29 (G13 check_task, G14 created with `checked` skips the supervisor); `stuck-check` 27/27 (O7 Đạt without a file is not met); acceptance 36/41 and recovery 20/25 as before; rescue, restart-resume, sweep, pr-review pass.

## Addendum: less waste per round, code review, one page per task

From the review of the whole flow (design 5.19): QC is skipped in a round whose own checks failed; QC tests again only criteria whose proof no longer reruns cleanly, with a full last pass; a proof that is a gate or acceptance command already run is not run again; a code review (another model when set) runs once QC passed, before the pull request, and blocks only on real bugs, security, contracts and quotable rules; the app opens each task on a summary page. Proof templates per task type are in `af-fleet-task`. Dropping settings waits for the shadow week; the candidates are listed in 5.19. The flow picture shows the code review and QC alone in acceptance.

Checks: unit 192 passed, 1 failed (the same); `stuck-check` 31/31 (P1 carry and final pass, P2 QC skipped on a failing gate, P3 code review sends back once, P4 summary page); `watchdog-check` 29/29; the other e2e scripts as before.

## Follow-ups

- Run one real task per repository with `policy: "shadow"` for a week, then compare `anti-stuck-shadow.md` with what happened, and set the budget and the ladder from that.
- Probe with real Claude Code whether `/goal` lets the developer stop on `Goal: blocked`, and whether `-p --resume` works in a worktree; then consider turning `resumeSessions` on.
- Fill `antiStuck.readyChecks` and `installCommand` for mvp and gf-assistant-server in `team.json`.
- The pre-existing e2e failures above.
