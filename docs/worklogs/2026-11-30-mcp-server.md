# MCP server: create and follow Agent Fleet tasks from any Claude Code session

Status: DONE

## Goal
Any Claude Code session (or other MCP client) can hand work to the Agent Fleet team and follow it, without opening the app. Approving or rejecting stays a human action in the app.

Decisions (from the user):
- Hand-rolled stdio JSON-RPC with no new dependency. The official SDK would pull in express, hono, jose and more just for HTTP transports.
- The tools only create and read. Approve, reject and request changes are not exposed.
- The server is registered at user scope.

## Success criteria
1. `packages/mcp` speaks MCP over stdio: `initialize`, `ping`, `tools/list`, `tools/call`. An unknown method returns -32601.
2. Tools: `list_repositories`, `list_workflows`, `create_task`, `list_tasks`, `get_task`. A repository can be given by name or path, and a workflow by name (the first one is the default).
3. Errors come back as tool errors with a readable message, never a crash. Covered: daemon not running, unknown repository, unknown workflow, invalid arguments, task id too short.
4. The real `claude` CLI uses the tools to create a task on an isolated daemon, and the task runs to completion and is gathered.
5. No new external package. typecheck, lint, and tests pass.
6. Registered at user scope, and `claude mcp list` shows the server connected.

## Result
Protocol check (`node scripts/e2e/mcp-protocol-check.mjs agent-fleet-binding`, isolated daemon):
```
initialize -> "2025-06-18" agent-fleet
initialize with unknown version -> 2025-11-25
tools -> list_repositories, list_workflows, create_task, list_tasks, get_task
ping -> {}
unknown method -> -32601
list_repositories -> ok: [ { "name": "be", ... "workspace": "Demo", "role": "backend" }, { "name": "fe", ...
create_task unknown repo -> TOOL ERROR: No repository named or located at "nope". Known repositories: be, fe.
create_task missing title -> TOOL ERROR: Invalid arguments for create_task: ✖ Invalid input: expected string, received undefined → at title ...
create_task unknown workflow -> TOOL ERROR: No workflow "nope". Known workflows: "Plan, approve, develop, review", "Plan and develop".
get_task short id -> TOOL ERROR: Give at least 4 characters of the task id.
unknown tool -> JSON-RPC error -32602: Unknown tool delete_everything
--- no daemon:
list_repositories -> TOOL ERROR: The Agent Fleet daemon is not running. Start the Agent Fleet app (it starts the daemon), then try again.
```

Real Claude (`claude -p --mcp-config … --strict-mcp-config`, Sonnet):
```
"mcp_servers":[{"name":"agent-fleet","status":"connected","source":"dynamic"}]
1 mcp__agent-fleet__list_repositories · 1 list_workflows · 1 create_task · 1 get_task
success cost 0.125 denials 0
```
The task it created (`65da3d14`, workflow "Plan and develop") reached `done`.

My check script shut the daemon down 3 seconds later, while the dev run was still gathering. That was a bug in the script, not in the daemon or the server. After a restart, the gather was retried, resolved a README conflict with earlier test work, and finished:
```
dev gather=merged into=fleet/20261130-0907
check on fleet/20261130-0907: contact lines=1 items line kept=true
```

Registration:
```
Added stdio MCP server agent-fleet with command: node C:/Users/DRT-PD3/projects/agent-fleet/packages/mcp/src/main.ts to user config
agent-fleet: node C:/Users/DRT-PD3/projects/agent-fleet/packages/mcp/src/main.ts - ✔ Connected
```
A read-only check against the real daemon listed mvp, gf-assistant-server and the rest. The real daemon still has 0 tasks.

Lockfile: the only change is the new `packages/mcp` importer, linking `@agent-fleet/shared` and the existing `zod` 4.6.7.

Gates:
```
typecheck=0
lint=0
      Tests  138 passed (138)
```

## Deferred
- The registered command points at this working tree. Checking out a branch without `packages/mcp` breaks the server until you switch back.
- No automated tests for `packages/mcp`, per the user's instruction. `mcp-protocol-check.mjs` is the repeatable check.
- Under Git Bash, a pipe path passed through an env var or argument loses a backslash (`\\.\pipe` becomes `\.\pipe`). The check scripts build the path in Node to avoid this.
