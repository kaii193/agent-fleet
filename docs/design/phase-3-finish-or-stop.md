# Phase 3 — a task finishes, or stops early with a report

Status: implemented on branch `feat/phase-3-anti-stuck` · 2026-12-22 (see `docs/worklogs/2026-12-22-phase-3-anti-stuck.md`; section 12 lists where the code differs from the first draft)

This design answers one question: once a task leaves the person's hands, what keeps it from getting stuck, and how do we know it works? Section 1 says what "stuck" means and how it is measured. Section 2 lists why tasks get stuck. Section 3 is the architecture: four lines of defence, and for every cause which mechanism handles it at each line, and whether that mechanism exists today. Sections 4 onward specify the mechanisms.

## 1. What "stuck" means, and the criteria

**Stuck:** the task keeps spending agent runs while producing neither **progress** (a completion criterion newly met) nor **information** (a failure never seen before). A task waiting for a person is not stuck; a task looping without one is.

Developer agents keep full freedom inside their worktree. Everything below either prepares the task before it starts, gives the agent better inputs between rounds, or observes results from outside after each round.

The system meets this design when, measured over all tasks from the progress ledger (section 5.2) and the task states:

| # | Criterion | Measured as | Target |
|---|---|---|---|
| K1 | Every task ends Done with every criterion proven, as a draft pull request with a stop report (or, where it cannot land as one, Needs you), or stopped at intake. None runs without end | tasks still running past their budget | 0 |
| K2 | A stuck task is noticed quickly | rounds between the last round with progress and the first escalation; and the stop | ≤ 1 before escalation; ≤ 4 before the stop (narrow, other model, one diagnosis) |
| K3 | A failure no code change can fix (environment, permission, contradicting criteria) stops the first time it is seen | rounds spent after the first such failure | 0 |
| K4 | No retry layer buys a task more than its budget | rounds and cost per task, against budget plus what a person granted | never above |
| K5 | A person can decide what to do from the stop report alone | stops where the person opened the run logs before deciding (asked in the app) | falls over time |
| K6 | Stops are right | stopped tasks that finished after a person only granted more rounds, without changing the task | set after the shadow week |

K6 keeps the other five honest: stopping everything after one round would meet K1–K4 and fail K6.

### Decision 2026-12-22: stop before the handover, not after

A task is stopped for a person only **at intake**, while the person who handed it over is the one who can fix it: a service that is not ready, an acceptance command that cannot run here. Once it runs, it is not stopped to wait for a person:

| While running | What happens |
|---|---|
| Out of budget, stalled, oscillating | what is done opens as a **draft pull request**, with a `stop.md` and a "Task chưa xong" box listing what is left. The person decides on the pull request. Only work that cannot land as a pull request of its own (a repository that lands locally, a sub-task, a fix to an existing pull request) stops for a person instead |
| `Goal: blocked`, a dead service, a refused command | the task **waits and is tried again on its own** every 15 minutes, up to 8 times; only after that does it wait for a person |
| A question, even a high-impact one | never stops the work: the developer goes on with its assumption, and the pull request lists it; a high-impact one is a box the person ticks before merging |

### Criteria: a task that runs is not stopped (N1–N7)

"Handed over" means a developer has started on the task; for a high-risk task, that is after its plan was approved, so plan approval belongs to intake. "Stopped" means waiting for a person after the handover. The judge between rounds (sections 3–5) only sees a developer run once it ends, so the criteria also cover a developer stuck inside a run that has not ended.

| # | Criterion | Measured as | Where |
|---|---|---|---|
| N1 | After the handover a task ends Done, or as a draft pull request with `stop.md`. It waits for a person only for an allowed reason | `node scripts/handover-report.ts` counts tasks waiting for a person by reason; any reason not allowed fails it | `shared/src/handover.ts` `personWaitOf` |
| N2 | No step waits for a person's answer while the task runs | questions become assumptions on the pull request | 5.12 |
| N3 | A blocked task (blocked, dead service, refused command) is tried again on its own, at most 16 minutes later | `Task.nextAttemptAt`; the guard tries it whether or not the sweep is on | `orchestrator.ts` `guard`, `task-coordinator.ts` `retryFailedTasks` |
| N4 | A developer stuck inside a run is ended and the task goes on with a new session | the watchdog (5.14); the run ends as a round, not as a failure | `run-watchdog.ts`, `orchestrator.ts` `tripWatchdog`, `guard` |
| N5 | Everything ends: each run within its caps, each task within its budget | no run past its caps, no task past its budget without a draft | 5.1, 5.14 |
| N6 | A daemon restart or a usage limit does not leave a task orphaned or two developers on one worktree | agents and commands a crashed daemon left running are ended before their tasks go on, and a task waits while that is not certain; the cut-off run is then resumed in its own session and worktree; only one daemon listens on the pipe | `orchestrator.ts` `endOrphanedAgents`, `run-processes.ts` `endRunProcesses`, `run-continuation.ts`, `process-tree.ts` `processStartedAt`, `ipc-server.ts` |
| N7 | A draft pull request is not merged unfinished | GitHub refuses to merge a draft; a required check fails while a box under "Cần người làm" is unticked | `templates/github/agent-fleet-person-todos.yml` |

**The handover gate.** Intake is the last place a person is needed, so everything that would make a running task wait for one is checked there, with the services and the acceptance probe. A task that fails a check waits at intake (`stopKind: "not-ready"`, a `stop.md` naming each gap); Start sends it through intake again. The checks (`handover-gate.ts` `handoverGaps`, run from `task-coordinator.ts` `runIntakeChecks`, with or without a supervisor):

| # | Ready when | Else, after the handover |
|---|---|---|
| R1 | the task has at least one criterion under "Done when:", or a goal (structure only; the quality of the criteria is the supervisor's note, never a reason to send the task back) | the verifier has nothing to prove |
| R2 | its acceptance commands run on the target branch (5.7) | they fail for reasons no code fixes |
| R3 | the repository's `readyChecks` pass (5.9) | the developer works against a dead service |
| R4 | the goal asks for no evidence the developer cannot produce and agrees with the acceptance commands (checked when the task is written) | the goal can never be met |
| R5 | a high-risk task's plan is approved | — |
| R6 | the tasks it depends on are done | — |
| R7 | its repository lands by pull request (not for sub-tasks and pull request fixes, which land through their feature or pull request) | out of budget, it can only wait for a person (`no-draft`) |
| R8 | the Task Rescue Worker is on in merge mode for the repository | a task that fails after its retries waits for a person (`rescue-off`) |
| R9 | the repository's developer may run every acceptance command (its command allowlist, every part of a compound command) | its runs are refused and it waits as `permission` |

`antiStuck.handoverGate: false` turns R1, R7, R8 and R9 off for a repository that accepts a task waiting for a person after the handover; `policy: "shadow"` skips them too. A single run of the acceptance commands cannot tell a flaky check from a steady one, and a service can still die after intake: those are the limits of the gate.

Allowed reasons to wait for a person after the handover, each with its code in `personWaitOf`: `stopped-by-person` (Stop pressed, pull request closed), `no-draft` (out of budget or stalled where the work cannot land as a draft pull request: local landing, sub-task, pull request fix), `wait-exhausted` (still blocked after 8 automatic tries), `rescue-gave-up` (the Task Rescue Worker rescued it 3 times, left it as it is, or failed 3 times on it, and marked the task with its root cause). Any other reason is counted as a broken promise: `rescue-off` (stopped for the Task Rescue Worker while it is off or only watching), `approval-after-handover` (a workflow step after the developer waits for approval), `unknown`.

## 2. Why tasks get stuck

| | Cause | Typical sign |
|---|---|---|
| C1 | **The requirement is not settled**: vague goal, contradicting criteria, a product choice nobody made, expected output never pinned | rounds that change direction; review keeps finding "not what the criterion says" |
| C2 | **The proof cannot work**: it cannot run here, already passes on today's code, or needs a service or account agents cannot reach | goal "not met" every round with the same reason |
| C3 | **The environment is broken**: a service down, a key missing, a command not allowed, a Claude Code update | the same connection or permission error every round |
| C4 | **The agent repeats or oscillates**: each round is a fresh Claude session that does not remember what it tried; fixing one criterion breaks another | same failure fingerprint, or the diff returning to an earlier state |
| C5 | **Tasks collide**: worktrees separate edits, but merging, linked `node_modules`/`.venv`, and the local database, Redis and test data are shared | merge conflicts; tests failing for reasons outside the task |
| C6 | **The system multiplies its own retries**: recovery resets review rounds, retries and rescues reset diagnoses | a task that is "on round 3" for the fourth time |

## 3. Architecture: four lines of defence

```
  person ── request ──▶ [A] INTAKE GATE ──▶ queue
                            brainstorm, readiness check, acceptance probe, collision rules
                                                  │
              ┌───────────────────────────────────▼────────────────────────────────────┐
              │ ROUND LOOP (one round = develop + check, across every repository)       │
              │  [B] KEEP ON COURSE            [C] DETECT                               │
              │  environment guard  ─▶ developer (round context, snapshot) ─▶ checks    │
              │                        ▲                                    (classifier)│
              │                        │                                        │       │
              │                escalation ladder ◀── progress judge ◀── ledger ◀─ verifier
              └───────────────────────────────────────────────────┬────────────────────┘
                     budget guard on every run start               │ stop
                                                                    ▼
                                             [D] EXIT: stop report ──▶ Needs you
```

- **A. Intake gate** — a task that cannot finish never enters the queue.
- **B. Keep on course** — between rounds, give the agent what it needs not to repeat itself and a working environment.
- **C. Detect** — after every round, decide from outside whether it bought progress or information.
- **D. Exit** — when it did not, end once, cleanly: a draft pull request with what is done and what is left, or a wait that retries on its own; a person is asked only at intake or when the waits run out.

Which mechanism handles each cause, at each line. **Have** = in the code or skills today; **New** = specified in this design (section number).

| Cause | A. Intake gate | B. Keep on course | C. Detect | D. Exit |
|---|---|---|---|---|
| C1 Requirement | `af-brainstorm` pins examples and decisions (Have); supervisor flags contradicting criteria (Have) | decisions passed to every round (Have); non-blocking questions (New 5.12) | `Goal: blocked — spec` (New 5.5) | stop report (New 5.6) |
| C2 Proof | "today" rule in `af-fleet-task` (Have, prompt only); goals asking for git, exit codes or the whole suite refused (Have); acceptance probe (New 5.7) | — | same criterion rejected two rounds running → stalled (New 5.3) | stop report |
| C3 Environment | `af-setup` and preflight (Have) | environment guard before each round (New 5.9); transient failures re-run (New 5.4) | check classifier stops on environment or permission (New 5.4); `Goal: blocked` (New 5.5); 20-minute inactivity stop (Have) | immediate stop (New 5.6); usage-limit pause (Have) |
| C4 Agent | size rule per task (Have, skill) | round context from the ledger (New 5.8); best-state snapshots (New 5.10); escalation ladder (New 5.11) | progress judge: stalled, oscillating (New 5.3); today only failing command names, 3 rounds (Have, coarse) | one diagnosis (Have; lifetime limit New 5.3), stop report |
| C5 Collision | serialise tasks sharing files or contracts; own install when dependencies change; own database when migrating (New 5.13) | conflict resolver agent (Have) | repeating conflict fingerprint → stalled (New 5.3) | `conflict` diagnosis (Have) |
| C6 Multiplying retries | — | budget never reset by a layer (New 5.1) | — | early stops are not retryable (New 5.6) |

The four lines are independent: a mechanism that misses at one line is caught at the next. The budget (5.1) is the last backstop for everything.

### What one round does

1. **Budget guard** (5.1): over budget → exit.
2. **Environment guard** (5.9): the repository's "Ready when" checks; a dead service is restarted once, otherwise exit with `environment`.
3. **Developer run** with the round context (5.8) and, at higher steps of the ladder (5.11), a narrower focus or another model.
4. **Snapshot** of the worktree (5.10).
5. **Gates and acceptance commands**, each failure classified (5.4); transient ones re-run; environment or permission → exit.
6. **Verifier** reproduces every criterion; the daemon appends the round to the **ledger** (5.2).
7. **Progress judge** (5.3): progress → next round or done; first round without progress → next step of the ladder; stalled or oscillating → one diagnosis, then exit.

## 4. Verified facts this design relies on

Read from the code at `0c56899`.

| Fact | Where |
|---|---|
| Each dev run has up to `DEFAULT_GOAL_ROUNDS = 8` goal check rounds, enforced by Claude Code's stop hook (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`) | `task-coordinator.ts:175`, `orchestrator.ts:185, 1860` |
| A blocking review or failing check sends the work back, up to `reviewRounds` (default 20, 1–30 per repository) | `finishReview`, `team-file.ts:75` |
| When a limit is hit, `recoverOrPark` starts a diagnosis, up to `MAX_DIAGNOSES = 2`; a `code` or `conflict` diagnosis starts a recovery round | `task-coordinator.ts:159, 1385, 1456` |
| A recovery round after a review stop **resets `reviewRound` to 0** | `startRecoveryRound` |
| Every stop is retryable up to `MAX_AUTOMATIC_RETRIES = 3` (`permission` and `spec`: 1), 15 minutes apart, and **each retry resets `diagnosisCount`** | `stopForAutomaticFix`, `retryFailedTasks` |
| A rescue or a person's Start goes through `startTogether`, which **also resets `diagnosisCount`**; the Task Rescue Worker may do this 3 times per task in merge mode | `startTogether`, `task-rescuer.ts` |
| The only no-progress check compares the list of failing gate and acceptance **command names**, 3 rounds in a row | `verify`, `MAX_NO_PROGRESS_ROUNDS = 3` |
| The verifier's report already carries a result per criterion (`Đạt`, `Chưa đạt`, `Cần người làm`, `Kiểm tay`), parsed by `criterionProofsOf` | `shared/src/acceptance-proof.ts` |
| Each run records `totalCostUsd` from Claude Code's result event | `orchestrator.ts:1917` |
| The developer's verdict line is `Goal: met` or `Goal: not met — <reason>` | `goal-verdict.ts` |
| The daemon can already create a worktree at a given commit, run commands there and delete it | `gatesFailingAtBase`, `compareChecks` |
| `AGENT_FLEET_MAX_BUDGET_USD` and `AGENT_FLEET_MAX_TURNS` limit one run, not a task | `config.ts`, `claude-command.ts` |

So the upper bound for one task today is about (1 + 3 retries) × (1 + 2 diagnoses) × 20 review rounds × 8 goal rounds ≈ 1,900 goal check rounds, before any rescue. Most tasks never come close; a task that cannot finish is the one that does.

## 5. Mechanisms

5.1–5.7 stop early and cleanly; 5.8–5.13 keep a task from getting stuck in the first place.

### 5.1 Task budget (never reset by a layer)

New field on `Task`:

```ts
spent: { rounds: number; runs: number; costUsd: number; activeMs: number; granted: number }  // all 0
```

- A **round** is one pass of developing and checking: the first development, each fix round after a review, each recovery round after a diagnosis. It counts once however many repositories it spans, so a task across three repositories is not stopped three times sooner. `runs` counts every agent run (dev, diagnosis, review, verifier) for the report.
- Each run's `totalCostUsd` and duration are added when it finishes. While a run works, `totalCostUsd` is counted from the tokens of each message and the list prices in `model-prices.ts`; the total Claude Code reports at the end replaces that count. A run that was cut off keeps what was counted, and a resumed run adds to it.
- Retries, diagnoses, rescues and a person's Start **do not reset it**. Only an explicit grant does (below).
- Limits come from the main repository's settings in `team.json`: `taskBudget: { rounds: 8, hours: 6, costUsd: null }` by default, each configurable per repository; `costUsd: null` means no cost limit. The budget is the backstop; the stall detector (5.3) should stop a stuck task well before it.
- One guard, `beginRound`, runs before every round. Over budget → what is done opens as a draft pull request (5.6); a repository without pull requests stops for a person instead.
- A person continuing a task past its budget grants more: Resume asks "how many more rounds?" (default +4), recorded as a decision by `person` and added to `granted`. The Task Rescue Worker cannot grant; its resumes count against the same budget.

### 5.2 Progress ledger

New field on `Task`, appended by the daemon after each verification and review round:

```ts
ledger: Array<{
  round: number; at: string;
  diffHash: Record<string, string>;   // per repository: sha256 of the worktree diff, proof/ and qc/ excluded
  failures: string[];                  // fingerprints of failing gates and acceptance commands
  met: string[]; notMet: string[];     // criteria, from criterionProofsOf on the verifier's report
  verdict: "clear" | "blocking" | null;
}>
```

- `diffHash` comes from `computeRunDiff`, which already exists.
- A **failure fingerprint** is the command plus the first error lines of its output, normalised: numbers, durations, hex ids, temp paths and timestamps removed, at most 3 lines. It replaces the command-name comparison in `verify`.
- `met` and `notMet` come from the verifier's report. They are an LLM's judgement, so they count toward progress but never stop a task on their own.

### 5.3 Stall detector

A pure function in a new `progress.ts`, unit-tested on its own:

```ts
judgeProgress(ledger): { kind: "progress" } | { kind: "stalled" | "oscillating"; reason: string }
```

A round is **progress** if at least one holds:
- a criterion appears in `met` that was never met before;
- a failure fingerprint appears that was never seen before, and the round's failures are not a superset of the previous round's (a new failure on top of the old ones is breakage, not progress).

A changed diff alone is **not** progress: an agent that rewords comments or renames variables every round would otherwise never stall. The diff is used the other way round:
- **Unchanged:** every repository's `diffHash` equals the previous round's → no progress, whatever the verifier says.
- **Oscillating:** a `diffHash` returns to a value seen two or more rounds earlier while `met` is not larger than at that time.

- **Stalled:** two rounds in a row without progress.

On stalled or oscillating, the coordinator calls `recoverOrPark` with the reason, as it does today at the round limit. The diagnosis is the one chance to change approach. `MAX_DIAGNOSES` becomes a lifetime limit per task (a new `diagnosesUsed` counter that resets nothing), so a retry or rescue cannot buy more diagnoses.

The review-round limit stays as a backstop; with the detector it should rarely be reached.

### 5.4 Failure classifier for checks

In `check-compare.ts`, `classifyCheckFailure(result) → "code" | "transient" | "environment" | "permission"`, from the output tail:

| Class | Examples | What happens |
|---|---|---|
| transient | `ECONNREFUSED`, `ETIMEDOUT`, `429`, `502/503/504`, "starting", "not ready" | re-run that command after 30 s, 60 s, 120 s; only then is it a failure |
| environment | missing environment variable named in the error, `could not connect` after the retries, a model key rejected (401) | stop now: `environment`, with the quoted line |
| permission | `command not found` for a command the task needs, `EACCES`, a denied tool | stop now: `permission`, naming the command |
| code | everything else | a normal failure; the developer fixes it |

Patterns live in one table so they can be extended per repository later. A wrong class costs little: `code` is the default, and the stall detector still catches what it misses.

### 5.5 Blocked exit for the developer

- `GOAL_VERDICT_INSTRUCTION` gains a third form: `Goal: blocked — environment|permission|spec: <reason>`, with the rule that the reason quotes the error or names the contradicting criteria.
- `readGoalVerdict` returns `{ kind: "blocked", failureKind, reason }`.
- The goal condition sent with `/goal` gets one sentence saying that a developer who reports `Goal: blocked` with quoted evidence has finished. **This needs a probe** (open question 1): the stop-hook checker decides when the run may stop, and it must accept a blocked report, or the developer keeps getting sent back until the goal rounds run out.
- `onRunFinished`: a blocked dev run skips diagnosis. The task waits and is tried again on its own every 15 minutes (up to 8 times, then a person), as a dead service or a refused command does.

### 5.6 Stop report and stopping state

Every early end writes the same report. Budget, stalled and oscillating then open a draft pull request; blocked, environment and permission wait and retry; intake stops (probe, a service not ready) wait for a person:

- `stopKind` set; a draft is landed as a draft pull request (no auto-merge); a wait is `isRetryable` with `needsPerson` empty until its retries run out; an intake stop has `needsPerson` set. The Task Rescue Worker leaves waits and person stops alone;
- `tasks/<id>/stop.md`, written by the daemon from the ledger, no model needed:
  - the criteria, each met or not, with the round it was met in;
  - runs, cost and time spent against the budget;
  - why it stopped, with the fingerprint or quoted error;
  - what changed in the last rounds (files touched per round);
  - the person's options: Resume with more runs, Pass → Done to open a pull request with what is done, edit the goal or criteria then Resume, Delete.
- `failureSummary` gets one plain Vietnamese line from the same data, for the card.

### 5.7 Readiness probe for acceptance commands

When the supervisor's readiness check passes and the task has acceptance commands, the daemon runs them once in a temporary worktree at the tip of the target branch (the same machinery as `gatesFailingAtBase`), within `CHECK_TIME_LIMIT`:

- cannot start, or classified `environment` / `permission` → the task stops at intake for a person (`stopKind: probe`), quoting the line;
- passes → **not** sent back (the 2026-12-07 decision stands: intake never sends a task back for its wording). It is recorded as `todayCheck` and told to the developer and the verifier: that command does not prove this change on its own;
- fails as `code` → queued as usual. The output is saved as `acceptance-today.md` either way.

Tasks without acceptance commands skip the probe. The probe runs the real commands once more, so a repository whose acceptance commands are slow or call a paid model can turn it off with `antiStuck.probeAcceptance: false`. Each command is limited to the same 15 minutes as any check.

### 5.8 Round context from the ledger

Each round is a fresh Claude session in the same worktree (`startTaskRun` keeps the worktree and base commit, not the session), so the agent does not remember what earlier rounds tried. The daemon writes `tasks/<id>/rounds.md` from the ledger and names it in every fix and recovery prompt:

- criteria already met, and the round they were met in: "do not break these";
- failures that repeated, with their fingerprint and how many rounds;
- the files each earlier round changed, and whether that round made progress;
- what the escalation ladder decided for this round.

Cheap, because the ledger already holds it. Where: `startFixRound`, `startRecoveryRound`.

Context is kept in three tiers:

1. **Facts by the daemon** (`rounds.md`): from the ledger, so no agent can get them wrong.
2. **The developers' hand-over** (`handoff.md`): append-only, one `## Round <n>` section per round with `### Tried / Result / Ruled out / Next / Questions`. The daemon records whether each round left one. `rounds.md` carries the last three sections in full and only the "Ruled out" lines of older ones. Where the notes disagree with the facts, the facts win.
3. **Resuming the session** (`--resume`): only when `antiStuck.resumeSessions` is on, the last round made progress and the ladder is at the bottom. Off by default until a real Claude Code run shows `-p --resume` works with `/goal` in a worktree.

The verifier is told never to read `rounds.md` or `handoff.md`.

### 5.9 Environment guard

Before each developer round, the daemon runs the repository's `antiStuck.readyChecks` (`{ command, start, waitSeconds }` in `team.json`, so it does not parse Markdown) in the repository's main checkout. A failing check: run its start command once in the background, poll until ready or `waitSeconds` pass, check again. Still failing → stop with `environment`, quoting the check, without starting the developer. Where: `orchestrator.ts` `checkEnvironment`, called from `beginRound`.

### 5.10 Best-state snapshots

After each developer round the daemon saves the worktree as a commit under `refs/agent-fleet/<task>/round-<n>-<repository>` (`snapshot.ts`, through a scratch index), so it never moves the worktree's branch or what landing commits. Snapshots are never deleted by the daemon. The daemon restores the best snapshot (most criteria met) only when a **stable** check regressed: a gate Agent Fleet runs itself that passed in an earlier round fails now (acceptance commands are run by the verifier, an agent, so they do not count as stable). A drop reported only by the verifier is not enough, because a model's judgement varies. After a restore, the next round's context says what was restored and why.

### 5.11 Escalation ladder

The first round without progress does not stop the task; it changes how the next round is run. One step per round, all inside the budget:

1. **Narrow** (first round without progress): the next round works on one failing criterion only (the one failing longest), with the others listed as "keep met".
2. **Fresh model** (second round without progress): the next round runs with the repository's `escalationModel`; unset skips this step. Experimental: the shadow week measures whether it helps.
3. **Diagnose** (next round without progress, or oscillation): the existing diagnosis, at most once for a stall (`diagnosesUsed`, which no retry or rescue resets).
4. **Exit**: what is done opens as a draft pull request with the stop report; nobody is waited for.

Progress at any step resets the ladder to the bottom, not the budget.

### 5.12 Non-blocking questions

A developer can end with `Question: <question> — assumed: <assumption> — impact: low|high|owner` and continue with the other criteria.

- **low** (naming, order, wording): the agent proceeds on its assumption; the assumption is listed in the pull request.
- **high** (behaviour, data, API, anything a criterion depends on): the work goes on too. The pull request lists it under "Assumptions the developers made" and the code review judges it. Only when no code review will run does it need the person.
- **owner** (money, stored data, who may do something; a few words also make a **high** one the owner's): one box `Xác nhận giúp lựa chọn của developer: …` for the whole pull request; the PR Reviewer Worker does not merge while it is unticked.

The agent never weakens a criterion or moves it to manual checks to get past a question; only a person changes what is expected.

### 5.13 Collision rules

Worktrees separate edits but not everything:

| Shared thing | Rule |
|---|---|
| The same contract or migration (`antiStuck.exclusivePaths`, by default `**/openapi.yaml`, `**/ERD.md`, `**/migrations/**`, `prisma/schema.prisma`, `alembic/versions/**`) | after each round the task claims the exclusive paths its diff touches. When an earlier active task already claims one, the later task gets `depends_on` on it and waits in the backlog until it is done, then goes on from its review |
| `node_modules` and `.venv`, linked as junctions to the main checkout | when a round changed `package.json`, a lockfile, `requirements*` or `pyproject.toml` and `antiStuck.installCommand` is set, the next round first removes the junctions in that worktree and runs the install there |
| The local database, Redis and test data | covered by the migration paths above: such tasks run one after the other. A database per task is left for later |
| Ports | already handled: each worktree starts services on a free port (`af-setup`) |


### 5.14 Watchdog inside a run

The judge (5.3) acts between rounds. A developer that keeps busy on the same failing step never ends its run, and the sweep only ends a run that is silent. The watchdog watches each developer run of a task while it runs, from the run's own events and its worktree:

| Trip | When (defaults) | Not counted |
|---|---|---|
| `repeating` | the same call (tool and target) fails with the same error fingerprint 5 times with no progress in between | calls that succeed (polling a server), different commands failing differently (the agent trying things) |
| `no-progress` | 30 minutes of work with no change in the worktree and no failing call turning into a passing one | time waiting for a background command or a wake-up (up to 60 minutes, as before), and a foreground call still waiting for its result |
| `no-result` | once a check has failed, 45 minutes of changes with no check getting better: no failing command passing, no fewer tests failing in the runner's summary line, no build error turning into a test failure. Changing files does not reset it | the time before any check failed (writing new code is not fixing), waiting time |
| `oscillating` | the worktree goes back to a version it had earlier in the run, twice, with no better result in between | — |
| `run-cap` | 90 minutes of work in one run, or the run used its `maxTurns` | waiting time, as above |
| `task-hours` | the task's hours run out during the run | a background command still running: the watchdog waits for it first |
| `silent` | no event for 20 minutes (the old sweep rule, now also on the guard's timer) | waiting time, as above |

Progress is only what can be checked: the worktree's diff against the run's base changed, or a call that failed now passes. Notes the agent writes for itself and what it says do not count.

A wait for a background command lasts at most 60 minutes from when it started, so the `task-hours` trip is delayed by at most that. A restarted daemon ends every process that carries the id of a cut-off run in its environment (`AGENT_FLEET_RUN_ID`), and the recorded agent process when its start time is within 10 seconds of the run's `spawnedAt`. When the start time of a living recorded process cannot be read, or a process does not end, nothing new starts in that worktree and the daemon tries again every 30 seconds.

When it trips: the agent's process tree is ended, the run ends as `succeeded` with `Run.watchdog` set (not as a failure, so no retry and no rescue), and the task goes on as after any developer run: snapshot, verification, review, the ledger (with `stuckRun`), the judge and the ladder. The next round starts a new session (never resumed) and `rounds.md` says what the stuck run was doing. A half-written file is in that round's snapshot; if it breaks a gate, 5.10 puts the best state back. Budget and the ladder bound how many such rounds there are.

The guard (`orchestrator.ts` `guard`) runs every minute on its own timer, whether or not the sweep is on: it ends silent runs, ticks every watchdog, reads each running developer's worktree, and tries the tasks whose `nextAttemptAt` has come. In `policy: "shadow"` the watchdog only writes `would end run …` to `anti-stuck-shadow.md`.

What counts (corrected on 2026-12-23): only a command that checks something is a check (a test, build or lint command, or one of the task's own gates, acceptance or proof commands), never a `grep` that finds nothing; each check is followed on its own; the `no-result` clock stands still once every check passes again; an edit resets `repeating`, and a different number of failing tests is a different failure. A gap of several guard beats is read as machine sleep: nothing is counted for it, and `Run.sleptMs` keeps it out of the task's hours (`absorbSleep`).

Settings, per repository under `antiStuck.watchdog`: `repeatLimit` (5), `noProgressMinutes` (30, 0 = off), `noResultMinutes` (45, 0 = off), `activeMinutes` (90, 0 = off), `maxTurns` (null). Tool output kept for the watchdog has its start and its end, where test runners print their summary.

### 5.15 Changing code without getting closer

Detecting a developer that guesses is half of it; the other half is making the next attempt different. Between rounds, a new failure counts as information once: a second round in a row that only finds new failures, with no criterion met and no fewer failing checks, is no progress (`progress.ts`). When the watchdog ends a run as `repeating`, `no-result` or `oscillating`, or the judge sees that random walk:

1. The round's snapshot already holds what the stuck run did (5.10), so nothing is lost.
2. The code goes back to the best earlier round, if it met at least as much.
3. The next session is new; it never resumes the stuck one.
4. What was tried and did not work is read from the runs' own events, not from what the agent says: each set of changed files followed by a check that still failed (`tried.ts`, `LedgerRound.tried`), and listed in `rounds.md`.
5. A diagnosis runs first, before the ladder narrows or escalates, and reads `rounds.md`. Its verdict decides: code or conflict, a recovery round on its plan; environment or permission, the task waits and is tried again (8 times); spec, the work opens as a draft pull request with the question for the person as a box to tick. A running task is not stopped for a person for any of them.
6. When a task ends as a draft having met some criteria and not others, what is left becomes a task of its own, held, with the criteria left, what was tried and the diagnosis; the draft says so. The person merges the draft, then starts it.

A task is still done only when the verifier proves every criterion and no gate that passed before fails.

### 5.16 What "done" means: the request was carried out

A task is reported done only when:

1. **Every criterion works, shown by a command Agent Fleet ran again itself.** The verifier gives, for each criterion it passes, one command that checks it (`<sub>Lệnh: \`…\`</sub>`). Agent Fleet runs that command again in the home worktree (`checkProofs`): it passes, the proof is `rerun`; it fails, the criterion is not met and the work goes back; there is no command, the command is not one the developer may run, or it cannot run here (a server, a key, a time-out), the proof is `weak` and the pull request gets a box "Kiểm tay tiêu chí …" for the person. The pull request lists each criterion with how it was checked (`## Agent Fleet tự kiểm lại`).
2. **The task's acceptance commands pass when Agent Fleet runs them itself**, after each round, with the gates (`verifyTask`; `antiStuck.rerunAcceptance`, on by default, off for a command too costly to run twice). Files matching `antiStuck.protectedPaths` (measuring scripts the repository names; empty by default) that the developer changed are put back first (`restoreProtected`). Any other file an acceptance command names and the developer changed is left as it is and becomes a box on the pull request: it may be the product itself, or a test the task extends.
3. **No gate that passed on the target branch fails.**
4. **Nothing that can make checks pass without the product working is left unseen**: an existing test, snapshot, fixture or CI file changed or deleted, or a mock, fake or stub added outside the tests (`suspect-changes.ts`), is a box on the pull request. An existing test file that was only changed may be confirmed by the agent review of the pull request instead of a person: the review compares the old and the new version of each file, and a file whose checks were removed, loosened or skipped is a blocking finding, never a confirmed one. A changed `conftest.py` outside `.github/` follows the same rule. Every other box here waits for a person.
5. **The criteria cover the request.** At intake the supervisor names any concrete outcome the request asks for that no "Done when:" line checks (`Uncovered:`); the handover gate stops such a task at intake (R10), while its author can still add the criterion.

Only a task with every proof `rerun` and nothing in 4 counts as proven (`isProven`) and may merge on its own; anything else waits for a person to merge, with one exception.

**The PR Reviewer Worker merges a pull request whose only suspicious changes are existing tests changed, once the agent review of its current head commit confirmed every one of them, found nothing blocking, and CI is green.** The limits of that rule:

- A confirmation belongs to one commit. A new commit needs a new review, and one file left unconfirmed holds the merge.
- The rule judges the whole change of the pull request at its head commit (`readHeadChanges`), with what the task that opened it recorded, so what a fix task or a person pushed later counts too. A changed old test that has no box in the description is given to the review all the same. While that change cannot be read, nothing is merged.
- CI must have run and passed. In a repository without CI nothing ran the changed tests again, so a person looks even when the review confirmed them.
- A task that changes several repositories has a pull request in each, and each one answers for its own files only: the box of a changed test is on the pull request of its repository (`isHeldByOtherPullRequest`, `suspectChangesHeldBy`). A change no pull request holds still waits for a person.
- Only a file that is certainly a test may be confirmed by the agent: its name is one test runners look for (`isTestFile`: `*.test.ts`, `*.e2e-spec.ts`, `*.cy.ts`, `test_*.py`, `*_test.go`, `*_spec.rb` and the like) and it is not in a folder of sample data, snapshots or fakes. Whatever is not recognised waits for a person.
- A person still looks when a test file was deleted (or renamed to another folder or another kind of name, where a test runner may not find it), when a CI or test config file changed other than a changed `conftest.py` outside `.github/`, when any other file of a test folder changed (a snapshot, a fixture, a setup file or a helper), when a file an acceptance command runs changed (also when that file is a test), when a mock, fake or stub was added outside the tests, and when a criterion is checked by hand.
- A changed `conftest.py` follows the rule of a changed old test, in any folder except `.github/`, because pytest loads it by that name; a `conftest.py` in `.github/` is a file of the CI, so a person looks at it. The review is told what loosening it means (`CONFTEST_CHANGE_RULES`): the new version skips tests or stops collecting them, replaces product code with a fake, swallows errors, or removes a check. Each of these is a blocking finding, and that file is not confirmed. A person still looks when a `conftest.py` was deleted, moved to another folder or made by renaming another config file, when an acceptance command runs it by naming it (`pytest tests/test_cart.py` only loads it), and when any other config file changed (`pytest.ini`, `tox.ini`, `.github/`). The box keeps its text "CI or test config changed". A pull request reviewed before this rule is reviewed once more at the same commit (`knowsConftestRules`), and what that older review confirmed about `conftest.py` does not count.
- Known limit: test settings kept inside a file with other uses (`package.json`, `pyproject.toml`, `setup.cfg`, `vite.config.*`), or in a config file whose name does not say which runner reads it and that is outside a test folder, are not detected.
- An acceptance command runs a file when it names it, or picks a test by any part of its name (`test-selectors.ts`): `vitest run cart`, a path without its extension or with a line, `--testPathPatterns=cart`, a glob such as `test/cart*.test.ts`. A command that runs a whole suite or a whole folder (`pnpm test`, `vitest run packages/app`) picks no file: if it did, no changed test could merge without a person.
- `isProven` does not change, so GitHub auto-merge is never turned on for such a pull request, nor for a stacked one whose branch holds a suspicious change by the time it moves to the target branch (`turnOnAutoMerge`): the rule lives in `pr-reviewer.ts` (`suspectReasonsOf`), the only place that knows the review of each commit.
- While CI, the review or a fix is still running, a changed old test is not shown as work for a person. It is when the review ended and left it open, or when no agent review will come.

After the fact, success is measured, not assumed: when a pull request merges, Agent Fleet compares its head with the last commit Agent Fleet pushed to that branch (`changedByPerson`), and records when a done task is reopened. The sweep report counts, over the last 7 days, pull requests merged as Agent Fleet left them, merged after a person added commits, and tasks reopened (`taskOutcomesOf`).



### 5.17 Problems with the task itself are fixed at intake

A person is there only until the handover, so a problem with the task itself must be found before it, not by a diagnosis at the end. At intake, after the readiness check and with the handover gate on:

1. **The supervisor reviews the task**, reading the repository, the acceptance commands and the person's earlier answers, and lists each problem as one question for the author (`Spec:`): a criterion that cannot be checked; criteria that contradict each other or an acceptance command; something the task assumes that the repository shows is false; work this machine cannot do; an open decision that changes what the user gets. Small choices are left to the planner. Each problem is a gap of the handover gate; all of them are in one `stop.md`, so the author answers once.
2. **Each criterion gets its proof planned** (`Proof n:` from the supervisor) and the command runs on the target branch with the acceptance commands, in one probe worktree. It must run and fail there. A criterion with no command, a command that already passes, cannot run here or that the developer may not run, stops the task at intake (`judgeProofPlan`), unless its author ended the line with `(kiểm tay)`, accepting a check by hand on the pull request. The plan is kept on the task (`proofPlan`), given to the developer as what to make pass, and to QC as its default `Lệnh`.
3. **An answer or an edit sends the task through intake again on its own**: `answer_task` and Start already did; an edit of a task stopped at intake now does too.
4. **A problem with the task found after the handover never stops it** (a spec diagnosis opens a draft with the question, 5.15), but it is recorded (`specEscape`) and listed in the sweep report, so the intake checks can be tightened.

Planning the whole task before the handover (moving the planner to intake for medium and high risk) is left for when the escape count shows it is needed.

### 5.18 Intake in the chat, and acceptance on QC's own output files

Waiting for the supervisor after creating a task, then reading a `stop.md`, puts the person's only chance to fix the task after they left. The intake now runs where the task is written:

1. **Claude in the chat does the supervisor's review with the person** (skill `af-fleet-task`, step 5): every "Done when" line carries `— Proof: <a request, a screen or a script, and what it must show>` or ends with `(kiểm tay)`; nothing in the request is left without a line; no contradiction, no false assumption about the code, no unanswered decision that changes what the user gets. It plans one proof command per line.
2. **`check_task`** (MCP) runs Agent Fleet's own intake on the draft without creating anything: the handover gate (now also: every criterion states its proof, `criteriaWithoutProof`), the services, and the acceptance commands and every proof command on the target branch (`probeOnTarget`), where each proof must fail (`planProofs`). Claude fixes each gap with the person and checks again until `ready`.
3. **`create_task` with `checked`** stores what was settled (`preChecked`: commit title, proof commands, time). Intake then skips the supervisor and only runs Agent Fleet's own checks again (`finishPreCheckedIntake`), in case the target branch moved. Editing the task drops `preChecked`. A task created any other way (an issue, the app) still goes through the supervisor and `stop.md`.

Acceptance is QC's, on its own output, and needs proof: for each criterion QC runs its Proof, saves the raw output it got (`qc/<n>-<name>.json`, `.txt` or `.png`), names it on a `**Tệp:**` line and quotes only that file. A criterion QC passes with no such file counts as not met (`antiStuck.requireProofFiles`, on by default). Agent Fleet does not judge the content itself: it reruns QC's command (5.16) and checks the file is there. The pull request lists each criterion with how it was checked and its files (`## Agent Fleet tự kiểm lại`).

### 5.19 Less waste per round, and a code review before the pull request

- **QC is skipped when Agent Fleet's own checks failed.** A round whose gates or acceptance commands fail is not done whatever QC finds, so QC does not run; the developer gets a short report pointing at the failing output (`skipQc`), and the round keeps the criteria met so far in the ledger.
- **QC tests again only what may have changed.** A criterion met last round with a proof command Agent Fleet reran is rerun now; if it still passes, QC does not test it again and its last section is kept in the report (`carriedCriteria`, `mergeCarried`). When every criterion is met and some were kept, QC tests everything once more, in full, before the task is done (`qcFinalPass`).
- **A command runs once per round.** A proof command that is also a gate or an acceptance command Agent Fleet already ran this round is not run again (`checkProofs`).
- **No-regression criteria a gate proves are run and judged by Agent Fleet.** A criterion that promises only that nothing else breaks, or that the tests or gates still pass, and is proven by one of the repository's gates, or by the whole test suite when a gate runs tests, is left out of the developer's goal, the check on the target branch and QC; its result comes from the gate run after the developer finishes, and a failing gate counts even when it already failed before the change. The proof's gates must also cover every check the criterion names (lint, typecheck, the tests, or every check), in each repository of the task that has such a gate; otherwise the developer and QC keep the criterion. This holds only when the proof asks for nothing else and the workflow has a review step, the only place the gates run; otherwise the criterion stays with the developer. A criterion that promises behaviour keeps the check on the target branch, where a gate already passes and so proves nothing, and QC tests that behaviour. Another suite, such as `pnpm test:e2e`, counts only when that script is a gate itself (`fleet-run-criteria.ts`, `gradeFleetRunCriteria`).
- **A code review runs once QC passed**, before the pull request (`startCodeReview`, `finishCodeReview`; `antiStuck.codeReview`, `codeReviewModel` for a model other than the developer's). It blocks only on bugs, security, contracts between repositories and quotable repository rules. A blocking review sends the work back for a round; after two, the work lands with the findings as a box for the person.
- **One page per task**: the app's first tab, `summary.md`, written from the task's state: where it stands, what it used, each criterion and how it was checked, what is left for the person, and where the details are.

Settings to review after the shadow week, and drop if nobody needs to change them: `watchdog.repeatLimit`, `watchdog.activeMinutes`, `watchdog.maxTurns`, `resumeSessions`, `rerunAcceptance`, `requireProofFiles`, `codeReviewModel`, `probeAcceptance`, `exclusivePaths`, `installCommand`.

### 5.20 Corrections from the review of 2026-12-23

- **Checks belong to a repository.** `passing` and `failures` name a check as `<repository>: <command>` (`checkName`), so the same gate passing in one repository no longer makes its failure in another look like a regression. Going back after a regression picks only a round where the regressed check passed.
- **Proof commands at intake.** A command is checked against the developer's allowlist before it runs, by a parser that respects quotes and refuses `$(…)`, backticks and redirects to files (`command-parts.ts`). What it did on the target branch is one of: `fails` (good), `unwritten` (its test or script does not exist yet; good, and named), `passes`, `broken` (the command itself is wrong) or `cannot-run` (a server nobody starts, a missing package, a refused command). When nothing could be tried, the task is not ready.
- **A missing report is not a verdict.** Old QC and code review reports are put aside before a new run. QC that writes nothing runs again once; so does the code review, and after a second silence the code is left for a person (`isCodeUnreviewed`) and never merges on its own.
- **`(kiểm tay)` stays with the person**, whatever command QC gives, and also when a planner rewrote the criteria (`manualCriteriaOf`).
- **The code review runs on a model the developers did not use**: `codeReviewModel`, else `escalationModel`, else `opus` or `sonnet`, whichever differs from the model the developers' sessions reported (`Run.modelUsed`).
- **A reopened task** starts with fresh QC and code review state. **Snapshots** of settled or deleted tasks are removed from the repository every hour (`pruneSnapshots`). When every criterion was kept from the last round, QC goes straight to its last full pass.

### 5.21 Fix tasks that can run, and reasons a person can act on

- **A fix task is checked before it is created.** The PR Reviewer Worker runs the text it wrote through the handover gate (`fixTaskDraftOf`, `findHandoverGaps`). When something is missing, the writer gets the list and writes once more; when it is still missing, no task is created and the pull request says why it needs a person. A gap that comes from the settings (the Task Rescue Worker is off, no developer) calls no model and is looked at again at the next check. The texts for a failing check and a conflict are written in code, with a proof for each criterion (`fix-task-text.ts`). The proof is a new test the developer writes, beside a changed code file or else beside the closest existing test, under a name the branch does not have yet, so it fails before the fix even when the existing checks pass (a file deleted on one side, a developer who may only run the tests, a change to docs only).
- **A pull request says an agent is on it only while one is** (`fix-task-standing.ts`). When its fix task is refused at intake, stops for a person or is deleted, the pull request needs a person and gives that reason, in the app and in the GitHub comment, as soon as the task changes. When the task runs again, it is blocked as before. A fix task that ended with no new commit on the pull request is named as ended, not as working.
- **A long review report is condensed, not cut** (`review-findings.ts`): every Important finding keeps its file and line.
- **The proof commands of a fix task are tried on the pull request's branch** (`ProbeStart`), with the base branch merged in when it fixes a conflict: that is the code its developer gets. On the target branch the problem does not exist yet. The rules of the gate are the same.
- **A stop at intake names the step that failed** (`intake-stop.ts`): the branch could not be fetched, the worktree could not be made, or the base branch could not be merged in. It says that a command cannot run only when one was tried, and it always says what to do. The error itself is in the task's technical details.
- **Git gives file names as they are** (`runGit` sets `core.quotepath=off`), so a file with an accented name can be staged, restored, and counted as an old test that changed.
- **Reasons are data** (`HandoverGap`, `MergeReason` in `shared`), and the app builds one short text from them. A task refused for a missing proof or no criteria offers the edit form instead of Resume, because the same text would be refused again. A pull request that needs a person names every reason that applies: the card counts the changed files, the task page lists them with what the review agent said of each.
- **A pull request description always fits GitHub's limit** (`pull-request-body.ts`): when it is too long, the oldest commands the developer ran are left out first, then the output of the checks. Criteria, decisions and to-do boxes are never cut, and `proof.md` stays complete.

## 6. Data and settings changes

- `Task`: `spent`, `budget`, `ledger`, `diagnosesUsed`, `ladderStep`, `stopKind`, `questions`, `claims`, `roundNote`, `todayCheck`, `pendingSnapshots`, `installedWorktrees`; all with defaults, so `state.json` loads unchanged. `Task.nextAttemptAt`, `LedgerRound.stuckRun`. `Run`: `model`, `resumeSessionId`, `watchdog`, `pid`, `spawnedAt`.
- `RepositorySettings` and `team.json`: one optional `antiStuck` object per repository; `reviewRounds` stays:

```json
"antiStuck": {
  "policy": "enforce",
  "budget": { "rounds": 8, "hours": 6, "costUsd": null },
  "readyChecks": [{ "command": "pg_isready -h localhost -p 5439", "start": "docker compose up -d db", "waitSeconds": 60 }],
  "escalationModel": null,
  "exclusivePaths": ["**/openapi.yaml", "**/ERD.md", "**/migrations/**"],
  "installCommand": "pnpm install",
  "resumeSessions": false,
  "probeAcceptance": true,
  "watchdog": { "repeatLimit": 5, "noProgressMinutes": 30, "activeMinutes": 90, "maxTurns": null },
  "handoverGate": true
}
```

`policy: "shadow"` computes everything and writes what it would do to `tasks/<id>/anti-stuck-shadow.md`, while the old limits decide.
- Task stop reasons: add `budget`, `stalled`, `oscillating`, `blocked` to the failure reasons the app shows.
- App: the task card shows `rounds used / budget` and a warning colour at 80 %; Resume on a budget stop asks for the extra rounds; open questions show on the card with an answer box.

## 7. Where it is in the code

| Mechanism | Code |
|---|---|
| Budget, spending, grants (5.1) | `task-coordinator.ts`: `startRun`, `addSpending`, `beginRound`, `overBudget`, `continueAfterEarlyStop` |
| Ledger (5.2) | `task-coordinator.ts` `recordRound`; diffs from `startReview`; fingerprints and passing gates from `orchestrator.ts` `verifyTask` |
| Progress judge (5.3) | `progress.ts` `judgeProgress`; `task-coordinator.ts` `decideNextRound`, `stopOrDiagnose` |
| Check classifier, re-runs (5.4) | `check-compare.ts` `classifyCheckFailure`; `orchestrator.ts` `rerunPassingFailures` |
| Blocked exit (5.5) | `goal-verdict.ts` `readBlocked`, `BLOCKED_AND_QUESTIONS_INSTRUCTION`; `goal-text.ts` evidence rules; `task-coordinator.ts` `readDeveloperExit` |
| Stop report (5.6) | `stop-report.ts`; `task-coordinator.ts` `stopEarly`; `task-rescuer.ts` skips early stops waiting for a person |
| Acceptance probe (5.7) | `orchestrator.ts` `probeAcceptance`; `task-coordinator.ts` `probeAcceptance` in `finishReadinessCheck` |
| Round context, hand-over, resume (5.8) | `round-context.ts`; `task-coordinator.ts` `writeRoundContext`, `describeRounds`, `resumableSession`; `claude-command.ts` `--resume` |
| Environment guard (5.9) | `orchestrator.ts` `checkEnvironment`; `check-compare.ts` `startDetached` |
| Snapshots (5.10) | `snapshot.ts`; `task-coordinator.ts` `snapshotRound`, restore in `decideNextRound` |
| Ladder (5.11) | `task-coordinator.ts` `decideNextRound`, `ladderOf`; `Run.model` in `orchestrator.ts` `executeRun` |
| Questions (5.12) | `goal-verdict.ts` `readQuestions`; `task-coordinator.ts` `recordQuestions`, the gate in `complete`, `## Assumptions the developers made` in the pull request; app `TaskDetail.tsx` |
| Collisions (5.13) | `task-coordinator.ts` `waitForClaimHolder`, `installWhereDependenciesChanged`; `orchestrator.ts` `installInWorktree` |
| Watchdog, guard (5.14) | `run-watchdog.ts`; `orchestrator.ts` `watchdogFor`, `tripWatchdog`, `guard`, `finishRun`; `task-coordinator.ts` `stuckRunOf`, the note in `decideNextRound` |
| Restart safety (N6) | `orchestrator.ts` `endOrphanedAgents`; `run-processes.ts` `endRunProcesses`; `run-continuation.ts`; `task-coordinator.ts` `continueInterruptedRuns`; `process-tree.ts` `processStartedAt` |
| Measuring N1 | `shared/src/handover.ts`; `scripts/handover-report.ts` |
| Less waste, code review, summary (5.19) | `task-coordinator.ts` `skipQc`, `carriedCriteria`, `mergeCarried`, `checkProofs`, `startCodeReview`, `finishCodeReview`, `summaryOf`; app `TaskDocumentTabs.tsx` |
| Intake in the chat, proof files (5.18) | `mcp/src/tools.ts` `check_task`, `create_task` `checked`; `orchestrator.ts` `checkTask`, `probeOnTarget`, `requiresIssue`; `task-coordinator.ts` `checkDraft`, `finishPreCheckedIntake`, `checkProofs`; `handover-gate.ts` `planProofs`, `criteriaWithoutProof`; `acceptance-proof.ts` (files) |
| Task problems at intake (5.17) | `task-scheduler.ts` `readReadinessVerdict` (`Spec:`, `Proof n:`); `task-coordinator.ts` `startReadinessCheck`, `judgeProofPlan`, `describeProofPlan`, `updateTask`; `orchestrator.ts` `probeAcceptance`; `task-sweep.ts` `taskOutcomesOf` |
| What done means (5.16) | `task-coordinator.ts` `checkProofs`, `suspectChangesIn`, `isProven`, `changedByPerson`; `orchestrator.ts` `verifyTask`, `restoreProtected`, `runInHomeWorktree`; `suspect-changes.ts`; `task-sweep.ts` `taskOutcomesOf`; `task-landing.ts` `pullRequestHead` |
| Handover gate (R1–R9) | `handover-gate.ts`; `task-coordinator.ts` `runIntakeChecks`, `checkReadyForHandover`, re-check on Start in `startTogether`; `orchestrator.ts` `rescuerActsOn` |
| Settings | `shared/src/domain.ts` (`AntiStuckSettings`, `DEFAULT_ANTI_STUCK`), `state-store.ts` (`antiStuckSchema`), `team-file.ts` |

## 8. Rollout

1. **Shadow.** Ship the ledger, the detector, the classifier and the budget counting with enforcement off. Each round writes what the detector would decide into the run log and `stop.md` drafts. Run real tasks for a week and compare: how many would have stopped, how early, and whether any of them later finished. This is the same pattern as the PR Reviewer's shadow mode.
2. **Enforce** the budget and the blocked exit first (they cannot misjudge progress), then the stall detector with the thresholds the shadow week supports.
3. **Keep-on-course mechanisms** one at a time, each measured against K2 and K6: round context (5.8) and environment guard (5.9) first, being cheap and safe; then snapshots (5.10), the ladder (5.11), questions (5.12).
4. **Readiness probe** (5.7) and **collision rules** (5.13) last, because they change what gets into the queue and when.

## 9. Tests

New e2e scripts with fake agents, in the style of `scripts/e2e/acceptance-check.ts`, plus unit tests for `judgeProgress`, fingerprints and `classifyCheckFailure`.

| # | Scenario | Passes when | Today |
|---|---|---|---|
| T1 | Fake developer never changes the worktree | narrow, other model, one diagnosis, then stops as stalled after 5 rounds with `stop.md`, not retryable | runs to the review-round limit, then diagnosis, then retries |
| T2 | Fake developer alternates between two diffs (A, B, A), same criterion failing | stops as oscillating after round 3 | runs to the limit |
| T3 | Fake developer ends with `Goal: blocked — environment: <error>` | Needs you after that run, no diagnosis | `not met`, diagnosis, recovery round |
| T4 | Acceptance command already passes on the target branch | recorded as `todayCheck` for the developer and the verifier; not sent back | queued and run |
| T5 | Acceptance command cannot start | sent back at intake, naming the command | queued and run |
| T6 | Rounds before a sweep retry, a diagnosis and a rescue | still counted after each; stops at the budget | counters reset by each layer |
| T7 | A gate fails once with `ECONNREFUSED`, then passes | re-run; not counted as no progress | counted as a failure |
| T8 | A "Ready when" check fails and the start command fixes it | round runs normally | developer starts against a dead service |
| T9 | A round breaks a gate that passed before | best snapshot restored, next round told why | the broken state carries on |
| T10 | Two rounds without progress, then progress after narrowing | ladder steps 1 → progress → back to bottom; task finishes | no ladder |
| T11 | `Question … impact: low` | task continues; assumption listed in the pull request | agent guesses silently |
| T12 | Fake developer meets one more criterion each round (must not break) | finishes with no stop within budget | passes |
| W1–W9 | `scripts/e2e/watchdog-check.ts`: same error 5 times; 30 minutes without change; silent with the sweep off; waiting for its own background command (not ended); out of turns; shadow; a blocked task tried again by the guard; a crashed daemon's agent ended on restart, a reused process number left alone | the run is ended as a round and the task finishes in a new session; nothing is ended that was only waiting | not covered |
| T13 | `pnpm typecheck`, `pnpm lint`, `pnpm test`, existing `scripts/e2e/*` (must not break) | green | green |

## 10. Out of scope

Sandboxing what agents can reach (network, `.env`), uninstall clean-up, cost dashboards, and anything that limits commands inside a round.

## 11. Open questions

1. Does Claude Code's `/goal` stop-hook checker let a run stop when the developer reports `Goal: blocked` with evidence, if the goal condition says so? Probe with real Claude Code before building 5.5. If it does not, the blocked line still ends the run when the goal rounds run out, and 5.5 only saves the diagnosis.
2. Defaults: 8 rounds and 6 hours per task, 2 rounds without progress. To be set from the shadow week.
3. Should `diffHash` ignore test files the developer writes and deletes in the same round? Probably yes; check on real ledgers.
4. A model-driven task can flip a criterion between met and not met from noise. Should `met` for such a criterion count only after it holds in two rounds?

## 12. Where the implementation differs from the first draft

- The readiness probe does not send back a task whose acceptance command already passes; it only records it (5.7).
- K2: the first round without progress escalates; the stop comes after the ladder and one diagnosis (up to four rounds after the last progress), not after two.
- A running task never stops for a person: stalls and budget open a draft pull request, blockers wait and retry, questions become boxes on the pull request (decision of 2026-12-22, section 1). Intake is the only place a task stops for a person, and it now also checks the repository's `readyChecks`.
- Collisions are detected from the diff after each round, not from the plan (5.13); a separate database per task is not built.
- Acceptance commands are run by the verifier agent, not by the daemon, so only gates count as stable checks for snapshots (5.10).
- `scripts/e2e/stuck-check.ts` covers T1–T13 plus shadow policy and collisions, 18 checks. `scripts/e2e/watchdog-check.ts` covers the watchdog, the guard and restart safety (W1–W9) and the handover gate (G1–G5), 15 checks.
- The watchdog (5.14), the guard's own timer and restart safety were added after the first implementation, once it was clear that the judge never sees a run that does not end.
