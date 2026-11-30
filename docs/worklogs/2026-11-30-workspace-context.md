# Workspaces and shared context for every run

Date: 2026-11-30 · Branch: feat/workspace-context (uncommitted) · Status: DONE

## Goal
Group repositories into workspaces and give every run the workspace's `AGENTS.md` plus the repository's own `CLAUDE.md`, because headless agents load neither on their own.

## Success criteria (from the approved phase 2 design)
- [x] W1 (daemon part): create a workspace, add projects with a role and hint, read and save its `AGENTS.md` through the daemon API; a project belongs to at most one workspace. The app screens for this come in a later PR.
- [x] W2: every run of a project in a workspace receives the workspace `AGENTS.md`.
- [x] W3: with `AGENTS.md` missing or empty, no run starts and the error names the file.
- [x] R1: every run also receives the repository's `CLAUDE.md` when it has one.
- [x] A `state.json` written before workspaces existed still loads.

## Decisions and trade-offs
- One combined context file per run, `<data>/run-contexts/<runId>.context.md`, passed with `--append-system-prompt-file`. One flag instead of relying on repeated flags (unverified), and the file is an exact record of what each run was told.
- The workspace context is always `<rootPath>/AGENTS.md`, outside every repository, as decided.
- `CLAUDE.md` is read from the main checkout, not the worktree; the worktree starts from the main checkout's HEAD, so they match unless you have uncommitted edits.
- Repository `AGENTS.md` files are not injected: mvp's is GitNexus tooling instructions that need tools these agents do not have.
- `AGENTS.md` is capped at 200 000 characters through the API.
- Workspace rules live in `workspaces.ts` as pure functions; file access sits behind `RunContextFiles` so the orchestrator stays testable.
- Applied to the real setup: workspace **GoFind** at `C:\GoFind\Projects` with mvp (core), gf-assistant-server (assistant), gofind-method (method).

## How to verify
```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
node scripts/e2e/run-e2e.mjs all
```

## Result
```
=== typecheck exit=0
=== lint exit=0
 Test Files  13 passed (13)
      Tests  130 passed (130)
build exit=0
```
```
PASS W3 no run starts while the workspace AGENTS.md is missing, and the error names it — createRun failed: Workspace "E2E" needs a non-empty C:\Users\DRT-PD3\AppData\Local\Temp\agent-flee…
PASS W2 the run received the workspace AGENTS.md — workspace=kestrel repo=tamarin
PASS R1 the run received the repository's CLAUDE.md — workspace=kestrel repo=tamarin
SUMMARY: 32/32 passed
```
```
workspace GoFind at C:\GoFind\Projects
  core       mvp
  assistant  gf-assistant-server
  method     gofind-method
context: C:\GoFind\Projects\AGENTS.md (35 lines)
```
- W1 — PASS (orchestrator and request-handler unit tests; real GoFind workspace created through the API).
- W2 — PASS · W3 — PASS · R1 — PASS (e2e lines above) · old state — PASS (`loads a state file written before workspaces existed`).

## Not done / follow-ups
- App screens for workspaces (W1 UI) — next UI PR.
- Why headless Claude Code loads no `CLAUDE.md` at all is still unexplained; R1 is the workaround.
- `orchestrator.ts` is now ~400 lines and holds workspaces, projects and runs; split workspace handling into its own service before the task pipeline lands.
