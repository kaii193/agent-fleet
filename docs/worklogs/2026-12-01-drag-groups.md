# Drag tasks between On hold and Backlog; dependent tasks move together

Status: DONE

## Goal
The user said: "cho kéo thả phần này không, kiểu đang on hold, kéo qua để implement, tasks nào phụ thuộc nhau thì kéo qua thì phải kéo đi chung còn ko thì ko cho kéo".

- Dragging a card from On hold to Backlog starts it.
- Dragging a card from Backlog to On hold holds it.
- Dependent tasks must move together, or not at all.

## Success criteria
1. Dropping an On hold card on Backlog starts it. Dropping a Backlog card on On hold holds it. No other drop is accepted.
2. Starting a task takes along every task it depends on that is still On hold, transitively. Holding a task takes along every queued task that depends on it, transitively.
3. When the group has more than one task, the app lists the group in a confirmation. Cancel moves nothing.
4. The daemon refuses a partial group, so the Start button and any other client cannot get around the rule.
5. The Start and Put on hold buttons in task detail follow the same rule.
6. typecheck, lint and tests pass. A UI e2e covers the refusal, the cancel, the group start and the group hold.

## Changes
- Daemon:
  - `startTasks({taskIds})` and `holdTasks({taskIds})` replace the single-task `startTask` and `holdTask`;
  - `TaskCoordinator.startTogether` and `holdTogether` check that the group is complete and name the missing tasks.
- App:
  - `task-groups.ts` computes `startGroupFor` and `holdGroupFor`;
  - `TasksView` makes On hold and Backlog cards draggable and those two columns drop targets, with a dashed outline while dragging;
  - `App.moveTaskGroup` confirms the group and calls the daemon. The detail buttons use it too.
- e2e:
  - the scripts call `startTasks`;
  - `run-e2e.mjs` adds `uiDrag`, which fires real DragEvents through CDP, and checks H1–H6 on a chain where C depends on B and B depends on A.

## Result
`node scripts/e2e/run-e2e.mjs workspace` (built app, CDP):
```
PASS H1 new tasks land On hold and show in the On hold column — 3 hold-check cards on hold
PASS H2 dragging C to Backlog asks to start A, B and C together, and cancelling moves nothing — A=on-hold B=on-hold C=on-hold · asked: These tasks depend on each other, so they start together: • Hold check C • Hold check B • Hold check A
PASS H3 the daemon refuses to start C without the on-hold task it depends on — startTasks failed: Start these together, because the tasks depend on them: "Hold check B"
PASS H4 confirming starts the whole group: B and C wait in the backlog, A is picked up — A=backlog B=backlog C=backlog
PASS H5 the daemon refuses to hold B while C, queued behind it, stays in the backlog — holdTasks failed: Put these on hold too, because they depend on the tasks: "Hold check C"
PASS H6 dragging B back to On hold takes C with it after one confirmation — A=failed B=on-hold C=on-hold
PASS D1 … D2 … D3 …
SUMMARY: 13/13 passed
```
In H4, A has no dependency, so it starts a real agent run. The script stops that run at once, which is why A ends as failed.

Gates:
```
typecheck: no errors
lint=0
 Test Files  14 passed (14)
      Tests  138 passed (138)
```

## Deferred
- Drag and drop works with a mouse only. There is no keyboard way to move a task. The Start and Put on hold buttons remain for that.
- A dependency that is already running, done or failed does not join the group. Only On hold dependencies do.
