# Daemon orchestrator, persistence and named-pipe IPC

Date: 2026-11-30 · Branch: feat/daemon-orchestrator (uncommitted, stacked) · Status: DONE

## Goal
A background daemon that owns all agent processes: queue with a concurrency limit, stop, durable state, and a local-only named-pipe API for the app.

## Success criteria
- [x] C3: three runs with limit 2 → two `running`, one `queued`; the queued one starts when a slot frees.
- [x] C7: Stop ends the agent process and marks the run `stopped`.
- [x] C10 (persistence): after a daemon restart history is intact, runs that were active become `interrupted`, queued runs resume.
- [x] C12: the daemon listens only on `\\.\pipe\agent-fleet-<user>`; no TCP.
- [x] Single instance: a second daemon exits with code 2.

## Decisions and trade-offs
- Daemon runs straight from TypeScript with Node 24 type stripping (`node src/main.ts`), no build step. Config `erasableSyntaxOnly` + `verbatimModuleSyntax` keeps the sources strippable; no parameter properties.
- Named pipe instead of localhost HTTP: web pages cannot reach it, so the DNS-rebinding class that Vibe Kanban just patched does not apply.
- State in `%LOCALAPPDATA%\agent-fleet\state.json` (atomic temp+rename, writes serialised); per-run event logs as JSONL. A corrupt state file stops the daemon with an error instead of silently resetting.
- Queued runs survive a restart and resume; running runs cannot (their processes die with the daemon) and are marked `interrupted`.
- All external input validated with zod at the boundary: IPC requests, method params, env config, state file, run logs. Unknown methods checked with `Object.hasOwn` so `toString` etc. are rejected.
- Overall size of PR 3 is above the 400-line target (orchestrator + persistence + IPC + tests); it is one logical unit — the daemon cannot be exercised with any part missing. Suggested reading order: `run-outcome.ts` → `orchestrator.ts` → `state-store.ts`/`run-log.ts` → `ipc-server.ts` → `request-handlers.ts` → `main.ts`.

## How to verify
```bash
pnpm test
node <scratchpad>/e2e/e2e.mjs basic      # C3, C12
node <scratchpad>/e2e/e2e.mjs stop-quit  # C7
node <scratchpad>/e2e/e2e.mjs restart    # C10
```
```powershell
$env:AGENT_FLEET_PIPE='\\.\pipe\agent-fleet-smoke'; node packages/daemon/src/main.ts   # twice → second exits 2
```

## Result
```
second instance exit code: 2
Another agent-fleet daemon is already listening on \\.\pipe\agent-fleet-smoke
--- TCP listeners owned by daemon pid 32496:
0
```
```
[04:52:16] PASS C3 with limit 2, three runs give two running and one queued — ["running","running","queued"]
[04:52:23] PASS C3 the queued run starts when a slot frees — ["running","succeeded","running"]
[04:52:33] PASS C12 daemon owns no TCP connections or listeners — pid 35352, tcp=0
[04:52:34] PASS C12 daemon did not inherit Electron's sockets (debug port freed after quit) — listeners on 9333: 0
[04:52:49] PASS C7 Stop ends the agent process and marks the run stopped — claude processes left: 0
[04:53:59] before kill running running queued
[04:54:00] PASS C10 history survives a daemon restart — 12 runs
[04:54:00] PASS C10 runs active at the restart are marked interrupted — {"runningId":"interrupted","secondId":"interrupted"}
[04:54:00] PASS C10 queued runs resume after the restart — running
```
- C3 — PASS · C7 — PASS (the test first waits until a `claude.exe` for that worktree exists, then checks it is gone) · C10 — PASS · C12 — PASS · single instance — PASS.

## Not done / follow-ups
- The named pipe uses Node's default security descriptor. On Windows that may grant read access beyond the owner; other local users cannot send requests without write access, but this was not audited.
- `pnpm test` covers orchestration with a fake executor; the real-process paths are covered by the e2e driver, which lives in the scratchpad and is not committed (see app-ui worklog).
