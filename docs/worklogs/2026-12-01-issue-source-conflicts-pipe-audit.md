# GitHub issue source, named-pipe ACL audit

Status: DONE (the pipe hardening itself is deferred and needs approval)

## Goal
Finish the features from the original plan:
1. Open GitHub issues carrying a label become Agent Fleet tasks. Reading is read-only through the user's `gh` login, every 5 minutes.
2. ~~An optional mode in which a gather conflict stops for a person.~~ Built and verified, then removed at the user's request: "để Agent tự giải quyết, trong luồng ở đây ko có human gì hết". Conflicts are always resolved by an agent.
3. An audit of who can open the daemon's named pipe.

## Success criteria
1. An issue with the label creates exactly one task: no duplicates on later polls or after a daemon restart. Nothing is written to GitHub.
2. A `gh` failure is recorded on the source (`lastError`, shown in the UI) and the daemon keeps running.
3. (Removed with the conflict mode; see Goal 2.)
4. The pipe's actual ACL is read and reported.
5. typecheck, lint, and tests pass.

## Result
### 1–2. Issue source
Ran `node scripts/e2e/issue-source-check.mjs`. It uses a scratch repo whose `origin` is `Go-Find-VN/mvp`, so `gh` reads real issues read-only. The isolated daemon has a non-existent `claude`, so no agent runs.
```
unknown workflow refused: saveIssueSource failed: Workflow nope does not exist
empty label refused: saveIssueSource failed: An issue source needs a label
poll 1: imported=3 error=null tasks=3
   #273 [CR-031] Đóng contract gap Sprint 1 (Foundation) — … | https://github.com/Go-Find-VN/mvp/issues/273 | workflow=Plan, approve, develop, review | body has issue link=true
   #514 [CR] Màn Lịch hẹn (Consumer) thiếu filter, … | https://github.com/Go-Find-VN/mvp/issues/514 | … | body has issue link=true
   #521 [DISPATCH] Premier Agent Candidate Discovery — … | https://github.com/Go-Find-VN/mvp/issues/521 | … | body has issue link=true
poll 2: imported=3 tasks=3 (no duplicates expected)
after restart: sources=2 poll 3 imported=3 tasks=3
no-remote repo: error="gh issue list failed in …/no-remote: no git remotes found" tasks=0 daemon alive=true
```
The automatic timer was checked separately with `AGENT_FLEET_ISSUE_POLL_MINUTES=1` and no manual poll:
```
saved at 00:41:13; waiting 75 s without polling by hand
lastPolledAt=2026-12-01T00:42:14.693Z importedCount=3 lastError=null tasks=3
```

### 3. Conflict mode (removed afterwards)
Before removal, ran `AGENT_FLEET_CONFLICTS=human node scripts/e2e/parallel-gather-check.mjs` with real agents, both editing the same line:
```
A  succeeded gather=needs-you into=null worktree=kept
   note: Conflicts with fleet/20261201-0041 in config.md; resolve them yourself, then gather again
B  succeeded gather=merged into=fleet/20261201-0041 worktree=removed
master untouched: true
```
No resolver run was created (the script lists resolver runs, and it listed none).

### 4. Named-pipe ACL audit
```
IdentityReference             PipeAccessRights AccessControlType
Everyone                     Read, Synchronize             Allow
NT AUTHORITY\ANONYMOUS LOGON Read, Synchronize             Allow
NT AUTHORITY\SYSTEM                    2032127             Allow
BUILTIN\Administrators                 2032127             Allow
DESKTOP-MEQG67U\DRT-PD3                2032127             Allow
Owner: DESKTOP-MEQG67U\DRT-PD3
```
Finding: this is Windows' default named-pipe DACL.
- Other local accounts cannot send requests, because Write is reserved to the owner, SYSTEM and Administrators.
- They can open the pipe read-only, and the daemon broadcasts run events (prompts, paths, agent output) to every connection.
- Node cannot set a custom pipe DACL.

Proposed fix, not implemented because it touches auth and needs the user's approval: the daemon writes a random token to a file under `%LOCALAPPDATA%\agent-fleet` that only the user can read. A connection receives notifications and is served requests only after it sends that token first.

Gates:
```
typecheck: no errors
lint=0
      Tests  138 passed (138)
```

## Deferred / notes
- An issue whose task failed (or was rejected) is never imported again, because de-duplication counts every task with that issue. A "retry" would have to be a manual new task.
- An issue body is snapshotted when the task is created. The label is the trust gate: on GitHub, adding a label needs triage or write access. On a public repo, an outside author could still have written the body. The standard workflow's plan-approval step is the human check before any code is written.
- Agent Fleet never creates the label on GitHub. Create `agent-fleet` (or whatever label you configure) yourself.
