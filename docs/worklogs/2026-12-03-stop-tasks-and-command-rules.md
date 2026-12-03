# stop_tasks, any-command agents, and directory command rules

**Status:** DONE

## Goal

Three problems showed up while running task c27072a5:

1. **No way to stop a task.** The MCP had no tool to stop a task. A session working on it had to ask the person to press Stop in the app.
2. **Directory prefixes never matched.** `.venv/Scripts/python scripts/` was in Assistant dev's allowed commands, yet `.venv/Scripts/python scripts/check_journey_anchor.py` was denied three times. Agent Fleet writes every allowed command as `Bash(<command>:*)`, and Claude Code matches that on whole words.
3. **Too strict.** The person asked that agents be allowed to run commands freely.

While testing, a fourth problem appeared: stopping a task during its diagnosis left it stuck in Develop, or marked it for an automatic retry, instead of Stopped.

## Success criteria

- C1 `stop_tasks` stops every running or queued agent of a task. The task becomes Stopped with no automatic retry, and `start_tasks` resumes it. A Queued task goes On hold. A task with nothing running is refused with the reason.
- C2 A command ending in `/` allows every command under that prefix.
- C3 `"*"` in an agent's allowed commands lets it run any shell command except the git and gh commands Agent Fleet runs itself. Read-only git is allowed.
- C4 Gates pass.

## Result

C2 and C3, tested with Claude Code itself (`claude -p --model haiku --permission-mode dontAsk`) in an empty git repository. The rules came from `bashRulesFor`:

| rule | `node scripts/check_a.js` | `git status --short` | `git commit --allow-empty` |
|---|---|---|---|
| old form `Bash(node scripts/:*)` | DENIED | — | — |
| `node scripts/` → `Bash(node scripts/*)` | RAN | RAN | DENIED |
| `*` → `Bash` + denies | RAN | RAN | DENIED (no commit created) |

C1 (`node scripts/e2e/restart-resume-check.ts`):
```
stop -> diagnosis task=failed retryable=false · fix task=failed retryable=false · running=0 · held: Task interrupted-held is on-hold and has no agent running to stop
PASS stopping a task stops its agents and leaves it Stopped without an automatic retry; a task with nothing running is refused
```
The same run with `task-coordinator.ts` stashed:
```
stop -> diagnosis task=developing retryable=false · …
FAIL stopping tasks
```
The MCP lists the tool (`node scripts/e2e/mcp-protocol-check.mjs agent-fleet`):
```
tools -> get_task_writing_guide, list_repositories, list_workflows, list_agents, create_task, update_task, list_tasks, get_task, start_tasks, stop_tasks, delete_tasks, get_sweep_report
```
`"*"` is accepted in team.json and kept when the app saves (`team-file-check`):
```
4 saved in the app -> file says web-dev model=sonnet commands=["pnpm test","*"] · …
```

C4:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · pr-review-check 31/31 · epic-check 25/25.

## Follow-ups

- With `"*"`, the agent can reach the network, databases and anything else on the machine through the shell. The prompt tells it not to change anything outside its worktree, a server or a shared database, but only git and gh are actually blocked.
- The app has no Stop button for a whole task yet; only the MCP tool and stopping single runs.
