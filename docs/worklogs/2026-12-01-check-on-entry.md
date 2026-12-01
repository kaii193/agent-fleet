# Check tasks when they enter Queued; On hold only means "not yet"

Status: DONE

## Goal
The user said: "khi tạo task ra thì phải đảm bảo task xong nằm ở queued còn hold on là chưa làm thôi … có thể tôi gọi tạo task nhưng quy định chưa làm thì ở hold on".

- Creating a task means doing it. The supervisor checks it at once. A task that passes waits in **Queued**, marked Ready. A task that fails goes to **Needs you**.
- Only when the user says "not yet" does it wait **On hold**, unchecked, until they drag it to Queued.

This replaces the earlier rule that every new task lands On hold.

## Success criteria
1. `create_task` (MCP) and the app form accept a "not yet" choice (`hold`). Without it, the task is checked at once.
2. Entering Queued starts the check immediately, without waiting for a run slot. Entering Queued happens on create, on a drag from On hold, on resubmit after Needs input, and after an edit while queued. Pass → Queued + Ready. Fail → Needs input.
3. A checked task runs its workflow when its turn comes, with no second check. A task that comes back to Queued unchecked (daemon restart, sweep retry) is checked when its turn comes.
4. A queued task cannot depend on a held task. Create and edit refuse it.
5. The user's 6 GFA tasks stay On hold.
6. typecheck, lint and tests pass. The real supervisor proves the three paths.

## Changes
- `Task.isChecked`. It is reset on edit, hold, retry and interruption.
- `TaskCoordinator.enqueue`:
  - with no supervisor, the task becomes backlog and is already checked;
  - otherwise the task becomes backlog and the check starts right away;
  - if the check cannot start, the task stays queued and is checked on its turn.
- `finishReadinessCheck` puts a passing task in backlog with `isChecked`, the resolved risk, and the commit title, instead of starting the workflow. `pull` starts the workflow directly when the task is checked.
- `createTask(…, hold)`, `startTogether`, `resubmit` and `updateTask` all go through `enqueue`. `assertNoHeldDependency` refuses a queued task that depends on a held one.
- Protocol: `CreateTaskParams { hold? }`. MCP `create_task` has a `hold` parameter, and its notes and next-step texts are updated.
- App:
  - the form has a "Not yet" checkbox, and the button reads "Add and check" or "Add on hold";
  - Queued cards show a Ready or Not checked chip;
  - the lane hints are updated.
- `gf-fleet-task` and the README describe the new flow. The e2e scripts no longer call Start after create, and the hold tests pass `hold: true`.

## Result
Real supervisor (`node scripts/e2e/issue-link-rule-check.mjs`, sonnet). The repository's CI requires an issue link:
```
created: checking / checking / on-hold
queued task depending on a held task: createTask failed: It depends on tasks that are On hold ("Add divide(a, b)"): hold this task too, or start those first
without issue -> needs-input · The PR must link a GitHub issue … the task author must give the issue number.
with #7 (after subtract) -> backlog (Ready) · Outcome is verifiable by reading calc.mjs, and the task names issue #7 …
held after 15s: stage=on-hold runs=0
dragged held #8 to Queued (startTasks)
held #8 -> checking
held #8 -> developing · The outcome is checkable by reading calc.mjs and the task names issue #8 …
```
UI (`node scripts/e2e/run-e2e.mjs workspace`): 13/13 passed (H1–H6 with `hold: true`, D1–D3). The board screenshot shows a Queued card with the green **Ready** chip.

Gates:
```
typecheck: no errors
lint=0
      Tests  138 passed (138)
```

## Deferred
- Every created task now costs one supervisor run at once, even when there are no free slots. The check runs queue behind other runs.
- The real-agent scripts (landing, review loop, backlog and so on) were updated, but only their syntax was checked. They were not re-run.
