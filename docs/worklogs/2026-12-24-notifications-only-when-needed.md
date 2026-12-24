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

## How to verify

```bash
node scripts/e2e/notification-check.mjs [folder for the screenshots]
node scripts/e2e/task-detail-check.mjs
node scripts/e2e/setup-gate-check.ts
node scripts/e2e/theme-check.mjs
pnpm exec vitest run packages/app
```

They start isolated daemons and apps, and call no model.

## Result

```
53/53 checks passed          notification-check.mjs
89/89 checks passed          task-detail-check.mjs
59/59 checks passed          setup-gate-check.ts
31/31 checks passed          theme-check.mjs
Tests  122 passed (122)      packages/app
```

The theme and unit test lines are from the first round, the setup-gate line from the second. Before the forms kept their repository, `notification-check.mjs` failed on two lines (51/53). Before notification clicks cleared open dialogs, `notification-check.mjs` failed on 15 lines (30/45).

With the old "Agent decided for" block put back for one run, `notification-check.mjs` failed on that line only (22/23).

## Not done / follow-ups

- The checks record notifications instead of showing them, so the real Windows toast is seen only in the installed app.
- Titles and the other parts of the task detail page still show "(tệp)".
