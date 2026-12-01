# Daemon survives broken pipes; held tasks are checked when created

Status: DONE for these two changes. Not done:
- MCP `start_tasks` and `wait_for_checks`;
- the "Start all" button;
- the Ready chip on held cards.

## 1. The daemon crashed on EPIPE
The board screenshot script crashed an isolated daemon about 100 ms after it started, twice in a row:
```
ERROR Uncaught exception; the daemon is exiting: Error: write EPIPE
    at afterWriteDispatched … at clearBuffer … at onwrite …
```
A write that was still queued for a client that had already disconnected surfaced as an uncaught exception. The daemon exited, and every running task with it.

The exact client could not be pinned down. A 5-run loop with a simpler script did not reproduce the crash. It looks timing-dependent, and it happens when short-lived clients disconnect while the daemon is broadcasting.

Fix (`ipc-server.ts`, `main.ts`):
- every IPC write has a callback that destroys the socket when the write fails;
- `process.stderr` errors that are EPIPE are ignored;
- an uncaught EPIPE is logged as "ignored" instead of exiting the daemon. Any other uncaught exception still exits.

Result: the same script that crashed the daemon 2 out of 2 times now ran twice with `EPIPE lines: 0 · exiting lines: 0`.

## 2. Held tasks are checked when they are created
The user said: "chỉ duyệt khi merge PR thôi còn plan và needs input thì sẽ ko xuất hiện nếu như đã planning đã tạo task xong". A task created with `hold` is now checked at once and returns On hold. When a person starts it later, it runs without a second check.

Changes in `task-coordinator.ts`:
- `Task.isHeld`;
- `check()` replaces `enqueue()`, and keeps held tasks On hold while and after they are checked;
- `startTogether`:
  - a checked task goes straight to backlog;
  - a task whose check is still running is marked checking and released;
  - otherwise the task is checked;
- `holdTogether` keeps the check result;
- `retry` keeps held tasks held;
- interrupted checks on held tasks are cleared;
- a stale check result (from before an edit) is ignored.

Result (`node scripts/e2e/issue-link-rule-check.mjs`, real supervisor):
```
created: checking / checking / on-hold
queued task depending on a held task: createTask failed: It depends on tasks that are On hold ("Add divide(a, b)") …
without issue -> needs-input · The PR validation workflow requires the PR body to link a GitHub issue …
with #7 (after subtract) -> backlog (Ready) · …
held after 15s: stage=on-hold runs=1          (checked at creation, still On hold)
dragged held #8 to Queued (startTasks)
held #8 -> checking                           (its creation check was still running)
held #8 -> developing                         (no second check)
```

## 3. Real mouse drag works
CDP drove a real mouse press, move and release from an On hold card to the Queued lane in the built app:
```
card draggable attr: true
events seen: ["dragstart","dragover","drop"]
stages after drag: failed,on-hold,…           (the dragged task started; it failed only because claude was a fake path)
```

Gates: typecheck clean, lint=0, tests 138/138.
