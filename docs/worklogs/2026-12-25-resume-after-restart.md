# Agents continue where they stopped after Agent Fleet restarts

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

Closing, updating or losing Agent Fleet while an agent works no longer throws its session away: the same run goes on in the same session and worktree.

## Success criteria

- C1 Code step: same session, same worktree, uncommitted file intact.
- C2 Plan and review steps are resumed too.
- C3 The resumed agent is told it was cut off, to look at the worktree and to recheck its last command.
- C4 After a sudden kill the old agent and the commands it left end before the resume; never two agents in one worktree; other processes stay.
- C5 Lost session, lost worktree, failing resume or a fourth interruption: the step starts again, the old run says why, and unfinished code stays when the worktree is there.
- C6 Rounds do not grow; cost and time cover both parts without the downtime.
- C7 A task a person stopped does not start again, also after a kill right after the stop.
- C8 Real Claude remembers what it was told before.
- C9 The task page shows when a run was resumed.
- C10 The update dialog says that agents continue.
- C11 The recovery check is no worse, and an older data file loads.
- C12 After every reopening the board shows what the daemon does.

## Decisions and trade-offs

- The run record is resumed, not copied, so rounds, cost, time and the limit of 3 resumes live in one place.
- Processes are found by `AGENT_FLEET_RUN_ID` in their own environment. A command whose parent has exited is invisible to a parent-child search. On Windows this reads the environment through PowerShell; when a policy blocks that, the recorded process id is still checked and the log says that left-over commands were not.
- While an old agent may still be alive, the task waits and tries again every 30 seconds.
- A process number can belong to a system process after a restart of the computer. `Get-Process` gives no start time for those, so `processStartedAt` then asks `Win32_Process`, which does. If no start time can be read at all, an agent started before the computer booted counts as gone; otherwise the task still waits.
- When a cut-off task does not continue its runs (edited, closed, stopped), `settleInterruption` cancels the runs still queued and counts what the cut-off ones spent.
- The goal is sent again with the note. Real Claude confirms it with "Goal set" on the resumed session.
- Cost: Claude Code reports a total only when a process ends by itself. A killed process reports nothing, and the resumed one reports only its own part (measured with the real CLI: 35% of the cost was left). So the daemon counts the cost itself from the tokens of each message (`--include-partial-messages`, `usage-reader.ts`), saves it when a message ends, and adds what the resumed process reports (`run-cost.ts`).
- After a process that ended by itself, the resumed total does include the earlier part. It is recognised because the reported total exceeds the counted messages by about the earlier cost; then nothing is added twice.
- Prices are the published list prices (`model-prices.ts`, 2026-12-25). They only matter for a part that was cut off; everything else uses the total Claude Code reports. A new model without a row uses the newest price of its family.
- Not exact in a cut-off part: the output of subagents is estimated from the length of what they wrote, and calls that never show in the stream, such as the goal checker, are missing.
- `AGENT_FLEET_MAX_BUDGET_USD` limits a run across its restarts: a resumed process gets what is left.
- A sign of life is saved once a minute, so after a kill the counted time can be off by about a minute.
- The app applied an answer from the daemon even when a newer update had arrived while it waited, so a resumed task could stay under "Waiting". `live-updates.ts` keeps the updates that arrive during a request and applies them again after the answer. The daemon sends an update for every change, so the last one is the newest. It covers the task, run and review lists, the answers to actions, the connection status, the update status and the events of an opened run.
- `replacesRunId` is one field more than planned: a replacement run needs it to go on in the existing worktree.
- Killing a Node daemon on Windows also ends its direct child. The end-to-end check starts its agent detached, so the agent really outlives the daemon.

## How to verify

```bash
node scripts/e2e/resume-after-restart-check.ts
AGENT_FLEET_MODEL=haiku node scripts/e2e/resume-after-restart-check.ts --real
node scripts/e2e/recovery-check.ts
node scripts/e2e/restart-resume-check.ts
node scripts/e2e/watchdog-check.ts
node scripts/e2e/update-check.mjs
node scripts/e2e/board-after-restart-check.mjs
pnpm exec vitest run packages/daemon/test/restart.test.ts packages/daemon/test/run-continuation.test.ts packages/daemon/test/run-processes.test.ts packages/daemon/test/run-cost.test.ts
```

Only `--real` calls a model.

## Result

```
20/20 passed        resume-after-restart-check.ts (42 to 71 seconds)
3/3 passed          resume-after-restart-check.ts --real
20/25               recovery-check.ts, the same five failures as before this change
4/4                 restart-resume-check.ts
33/33               watchdog-check.ts
40/40               update-check.mjs
23/23               board-after-restart-check.mjs 21 (before the fix: 2 of 9 reopenings and both late answers wrong)
```

One earlier run failed line 6 with "2 agents at once", measured by looking up process ids. The resumed agent had found nothing old alive. The check now uses signs of life that the agents write themselves; 75 repeats under load showed exactly two agents, never overlapping. A process id reused by Windows fits the first reading but was not caught in the act.

## Follow-ups

- When a developer's session is reused in the next round (`resumeSessions`), Claude Code's total may include the earlier run, so its cost may be counted twice. It was so before this change.
- Commands left behind by a run that finished normally still are not ended.
