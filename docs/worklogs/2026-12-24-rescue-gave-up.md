# Tasks the Task Rescue Worker gave up on are marked, with their root cause

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A person sees at once which stopped tasks nobody will rescue any more, why they stopped at first, and what to decide. Tasks still waiting for rescue stay with the agents.

## Success criteria

- C1 Rescued 3 times with no code to open: marked with the root cause, the number of rescues and the time.
- C2 Left as it is by the worker: marked; without a diagnosis the cause is the saved stop reason.
- C3 A worker error is tried again; the third one marks the task.
- C4 Waiting for rescue, waiting to retry, stopped by a person, shadow mode: never marked.
- C5 The board shows the two kinds in "Rescue gave up" (Needs you) and "Retrying or waiting for rescue" (Agents working).
- C6 The detail shows the root cause, why the worker stopped and each rescue.
- C7 Answering or resuming clears the mark and runs the task; editing clears it and the worker looks again.
- C8 `get_task` and `list_tasks` return the root cause; other tasks return null.
- C9 Rescues work as before, and an old state file still loads.

## Decisions and trade-offs

- One rule in `TaskCoordinator.update` clears the mark whenever the task is no longer a stop the worker could take, so no caller can forget it.
- The mark and the rescue history are written without moving `updatedAt`, because the worker recognises a handled stop by that time.
- The root cause is the cause of the first stop of this series of rescues. When the latest stop has another cause, `why` says it too.
- A diagnosis counts only when the stop reason quotes it. Otherwise the diagnosis of an earlier stop would be shown as the cause of a later one.
- The worker's answer is dropped when the task was resumed, answered or edited while it was thinking (it may take 5 minutes).
- An answer that cannot be carried out (the task cannot be resumed) counts as a worker error too; otherwise it would be tried at every check.
- The first version of the rescue file after this change looks once more at stops handled before, so tasks abandoned earlier get their mark. A stop only seen in shadow mode is looked at again once the worker acts.

## How to verify

```bash
node scripts/e2e/rescue-gave-up-check.ts [--shots <folder>]
node scripts/e2e/rescue-check.ts
node scripts/e2e/board-layout-check.mjs
pnpm exec vitest run packages/app packages/daemon/test/stop-cause.test.ts packages/daemon/test/handover.test.ts
```

They use a fake rescue writer and isolated daemons, and call no model. `--shots` opens the real app.

## Result

```
37/37 checks passed          rescue-gave-up-check.ts
40/40 checks passed          rescue-gave-up-check.ts --shots
21/21 checks passed          rescue-check.ts
74/74 checks passed          board-layout-check.mjs
```

## Not done / follow-ups

- The new wording of the `leave` verdict was not tried with the real model.
- Rescues made before this version are only in the worker's activity log; the detail page says so.
