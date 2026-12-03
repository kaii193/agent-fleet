# Right-click menus, a styled confirm dialog, links in the browser, editing Stopped tasks

**Status:** DONE

## Goal

- Every task action is one right-click away.
- Confirmations look like the rest of the app instead of the Windows `confirm` box.
- Pull request and issue links open in the system browser.
- A Stopped task's goal can be fixed and the task resumed, which is what Claude Desktop wanted for d46eea8d and was refused.

## Success criteria

- C1 Right-clicking a task card, a List row or a feature row opens a menu with the actions that fit its stage:
  - Open details;
  - Start / Put on hold / Resume / Pass → Done;
  - Archive / Unarchive;
  - Open pull request / Open issue;
  - Copy task id;
  - Delete task.
- C2 Every `window.confirm` in the app is replaced by a dialog that has a title, the affected task titles, Cancel, and a confirm button, red for deleting. Escape closes only the top layer.
- C3 `http(s)` links that open a new window go to the system browser.
- C4 `update_task` accepts a Stopped task, and the task keeps its finished steps.

## Result

C1, C2: the built app was driven over the Chrome DevTools protocol against an isolated daemon. A real right-click opened the menu:
```
menu items: Open details | Start | Copy task id | Delete task
click result: clicked
debug: {"dialogs":1,"backdrops":1,"errors":[],"menu":false}
after Escape, dialog open: false task still listed: 1
```
Screenshots of the menu (light) and the delete dialog (dark) were checked.

Capturing the first screenshot fires `resize` and `blur` in the page, and those close the menu. The harness therefore takes one warm-up capture before the right-click. In the app the menu closes on those events on purpose.

C3: `setWindowOpenHandler` in the main process sends `http(s)` URLs to `shell.openExternal` and denies the new window. Type-checked; not clicked in the running app.

C4 (`scripts/e2e/recovery-check.ts`):
```
PASS a Stopped task's goal can be fixed and it keeps its finished steps — failed goal=the migration file is valid SQL devRuns=1
19/19 checks passed
```

Gates:
```
lint 0
      Tests  138 passed (138)
epic-check 25/25 checks passed
```

## 0.1.10: never ask for exit codes or git evidence

Task cd43b184 (#1400) stopped after 7 rounds. The code was right, but its goal asked for three things the developer cannot show:
- exit codes: a command that succeeds prints none, and `echo $?` is not an allowed command;
- a diff;
- "no `.spec` file added" and "`clearQuestion` unchanged": both need git, which the developer cannot run.

The "report the exit code" wording came from the rules added earlier today, and is now fixed everywhere:
- Developer prompts, first run and recovery: quote the summary line each command prints; never claim anything that needs git.
- gofind-method `team.json` (developers, plus the supervisor) and the `gf-fleet-task` skill, pushed to Go-Find-VN/gofind-method#21 as `4a8ee14`. The supervisor now sends back goals that ask for diffs, unchanged files, branch names, exit codes, full output or real services. The daemon reloaded the file with no error.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, recovery-check 19/19.

## 0.1.11: pull request chip on task cards

A done card said "PR open, waiting for a merge", but the board gave no link. Each landing with a pull request now shows a chip (`PR #1404 ↗`) in the card footer, coloured by state: open is blue, merged green, closed grey. Clicking it, or pressing Enter, opens the pull request in the browser without opening the task.

Checked against the live daemon, read-only, with the built app:
```
pr chips: PR #1403 ↗:pr-chip pr-open | PR #1404 ↗:pr-chip pr-open | PR #46 ↗:pr-chip pr-merged
```
Typecheck 0 errors, lint exit 0. Only the app changed, so 0.1.11 was installed without restarting the daemon.
