# Worktree cleanup and logon autostart

Date: 2026-11-30 · Branch: feat/autostart-worktree-cleanup (uncommitted, stacked) · Status: PARTIAL

## Goal
Remove a finished run's worktree safely from the app, and let the daemon start by itself when the user logs on.

## Success criteria
- [x] C11: deleting a worktree asks for confirmation; a branch with unmerged commits asks a second time; declining at either step changes nothing.
- [ ] C10 (autostart part): the daemon starts when the user logs on to Windows. **Partially verified** — see Result.

## Decisions and trade-offs
- Worktrees created by `claude --worktree` are locked; cleanup unlocks only when `git worktree list --porcelain` reports a lock, then `worktree remove --force` (the first confirmation states that uncommitted changes are lost), then `branch -D` on `worktree-<name>`.
- "Unmerged" means the branch is not an ancestor of the main checkout's HEAD. If that check itself fails, the branch is treated as unmerged and the user is asked — the safe default.
- A worktree folder already deleted by hand is handled with `git worktree prune`.
- After deletion the run keeps its history but its `worktreePath` becomes `null`.
- Autostart uses Task Scheduler (`scripts/register-autostart.ps1` / `unregister-autostart.ps1`): logon trigger for the current user, `RunLevel Limited`, no admin needed, no time limit, 3 restarts. Node runs under `powershell -WindowStyle Hidden` so no console window stays open.
- Per your decision the task was registered, triggered once, verified, then unregistered.

## How to verify
```bash
pnpm test                                   # worktree-cleanup tests use real git with a locked worktree
node <scratchpad>/e2e/e2e.mjs cleanup       # C11 through the UI, confirm() stubbed and recorded
```
```powershell
scripts\register-autostart.ps1; Start-ScheduledTask agent-fleet-daemon
Test-Path "\\.\pipe\agent-fleet-$env:USERNAME"
scripts\unregister-autostart.ps1
```

## Result
```
✓ deleteRunWorktree > removes a locked worktree with uncommitted changes and its merged branch
✓ deleteRunWorktree > asks for confirmation before deleting a branch with unmerged commits, and changes nothing
✓ deleteRunWorktree > deletes the worktree and the unmerged branch once confirmed
✓ deleteRunWorktree > cleans up git's record when the worktree folder was already removed by hand
```
Mutation (unlock step removed):
```
     × removes a locked worktree with uncommitted changes and its merged branch 208ms
     × deletes the worktree and the unmerged branch once confirmed 263ms
      Tests  2 failed | 2 passed (4)
```
UI e2e:
```
[04:57:42] PASS C11 cancelling the first confirmation deletes nothing
[04:57:42] PASS C11 merged run: one confirmation, worktree folder and branch removed — ["Delete this run's worktree? Uncommitted changes in it will be lost."]
[04:57:44] PASS C11 unmerged branch asks a second time, and declining keeps everything — [..., "Branch worktree-run-1178c238-… has commits that are not merged. Delete the branch and its commits anyway?"]
[04:57:45] PASS C11 confirming twice removes the unmerged worktree and branch
[04:57:45] SUMMARY cleanup: 4/4 passed
```
Autostart:
```
task exists before: False
Registered scheduled task 'agent-fleet-daemon' for DESKTOP-MEQG67U\DRT-PD3 running C:\Users\DRT-PD3\projects\agent-fleet\packages\daemon\src\main.ts
trigger: MSFT_TaskLogonTrigger user=DESKTOP-MEQG67U\DRT-PD3
principal: DRT-PD3 runlevel=Limited
default pipe exists after Start-ScheduledTask: True
task state: Running
2026-11-30T04:57:58.675Z INFO agent-fleet daemon 6560 listening on \\.\pipe\agent-fleet-DRT-PD3, data in C:\Users\DRT-PD3\AppData\Local\agent-fleet
daemon still alive after Stop-ScheduledTask: True
Unregistered scheduled task 'agent-fleet-daemon'
task exists after: False
```
- C11 — PASS.
- C10 autostart — PARTIAL: the task registers without admin with a logon trigger, and the task's action starts a working daemon. The logon trigger itself was not exercised (it needs a log-off/log-on), and the task is now unregistered as you chose.

## Not done / follow-ups
- `Stop-ScheduledTask` stops PowerShell but leaves the node daemon running; stopping must go through the daemon (or its PID). A `scripts/stop-daemon.ps1` or a `shutdown` IPC method would close this gap.
- The autostart verification created `%LOCALAPPDATA%\agent-fleet\` (daemon.log, empty `runs\`). Left in place: it is the real data directory the daemon will use.
- To verify the logon trigger: run `scripts\register-autostart.ps1`, sign out and in, then check `Test-Path "\\.\pipe\agent-fleet-$env:USERNAME"`.
