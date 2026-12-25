# Notify only when a person is needed, and open that thing on a click

Date: 2026-12-24 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

A Windows notification appears only when a person has something to do, once per thing, and a click opens exactly that thing.

## Success criteria

- C1 A task that needs a person gives one notification; a click shows the minimized or hidden window and opens the task.
- C2 A pull request with no task opens its marked row in the PRs tab.
- C3 Agent decisions, retries and merges by the worker are silent; decisions stay on the task detail page.
- C4 Repeated updates, and a pull request that gets a task later, are announced once.
- C5 Three things within 10 seconds become one notification that opens the board.
- C6 A switch in the header turns notifications off, and is remembered; the count stays.
- C7 Criteria show short file names.
- C8 The task detail page still works.

## Decisions and trade-offs

- Every notification waits up to 10 seconds, because only then is it known whether there is a third thing.
- Waiting things are not remembered as announced until they are shown, so closing the app inside the window does not lose them.
- A pull request of a task in the short `landing` stage stays remembered. Without that, the moment between landing and done would announce it again.
- A task that fixes its own pull request (a reopened task) does not hide itself: only another task counts as the fix task to announce instead.
- A click on the grouped notification shows the board without changing the saved Board/List choice.
- A click on any notification first clears whatever could cover the target: run detail, task detail, the done-elsewhere form, a confirm question (counts as Cancel) and the task menu close. A half-written new task or quick run is set aside, not closed, so the typed text is there when the form is opened again.
- Both forms take their preselected repository once, when they open. It used to follow the filter on every render, so a grouped click that reset the filter moved a set-aside draft to another repository.
- The grouped notification opens the board even when all its things are pull requests with no task, as the criterion says.
- The AGENTS.md editor stays open on a pull request or grouped click: it sits beside the content and covers nothing.

- After the merge with the app update and "Rescue gave up": a click also hides the update dialog, which does not cancel a running update. A task in "Rescue gave up" is announced for itself, like one in "Decide or approve", even when its pull request was announced before.
- While GitHub works out mergeability, a task stays remembered only in `landing` and `done`. A reopened task that asks a question is a new need and is announced.
- After the merge with `88df0ed` (dependent tasks): the "New task" form keeps both the set-aside state and the new "Run after" list. The new line "After ... is finished" showed a file path from the other task's title on the task detail page, so it hides file names there like the rest of the page. `task-detail-check.mjs` expects the new wording.

## How to verify

```bash
node scripts/e2e/notification-check.mjs [folder for the screenshots]
node scripts/e2e/task-detail-check.mjs
node scripts/e2e/setup-gate-check.ts
node scripts/e2e/theme-check.mjs
node scripts/e2e/update-check.mjs
node scripts/e2e/rescue-gave-up-check.ts
node scripts/e2e/dependency-wait-screens.ts
pnpm exec vitest run packages/app
```

They start isolated daemons and apps, and call no model.

## Result

```
56/56 checks passed          notification-check.mjs
89/89 checks passed          task-detail-check.mjs
59/59 checks passed          setup-gate-check.ts
31/31 checks passed          theme-check.mjs
39/39 checks passed          update-check.mjs
37/37 checks passed          rescue-gave-up-check.ts
2/2 checks passed            dependency-wait-screens.ts
Tests  198 passed (198)      packages/app
```

All lines are from the merged code. Before the waiting line hid file names, `task-detail-check.mjs` failed on one line (88/89). Before a click hid the update dialog, `notification-check.mjs` failed on three lines (53/56), and the two new tests in `attention.test.ts` failed before the rules changed. Before the forms kept their repository, `notification-check.mjs` failed on two lines (51/53). Before notification clicks cleared open dialogs, `notification-check.mjs` failed on 15 lines (30/45).

With the old "Agent decided for" block put back for one run, `notification-check.mjs` failed on that line only (22/23).

## Not done / follow-ups

- The checks record notifications instead of showing them, so the real Windows toast is seen only in the installed app.
- Titles and the other parts of the task detail page still show "(tệp)".
