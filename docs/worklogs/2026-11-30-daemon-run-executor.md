# Daemon run executor

Date: 2026-11-30 · Branch: feat/daemon-run-executor (uncommitted, stacked on chore/scaffold) · Status: DONE

## Goal
Start one headless Claude Code agent in its own worktree, stream its output as typed events, and stop it together with every process it started — without ever bypassing permissions.

## Success criteria
- [x] C4 (executor part): stream-json lines become typed events carrying status inputs, cost and session id.
- [x] C6: the built command never contains `bypassPermissions`, `--dangerously-skip-permissions` or `allow-dangerously`; a unit test asserts it.
- [x] E1: the prompt reaches claude over stdin unchanged, including quotes, newlines and a leading dash.
- [x] E2: stop kills the agent and its descendants (a test that fails when a plain kill is used).
- [x] E3: against real claude 2.1.332 on native Windows, an outside write and a non-allowlisted Bash command are both refused.

## Decisions and trade-offs
- Prompt goes over **stdin**, not argv: no argument-injection for prompts starting with `-`, no 32 k Windows command-line limit.
- Enforcement is passed per run through `--settings` JSON (`blockReads/WritesOutsideWorkingDirectories`, `worktree.baseRef: head`), so it holds even in repos with no `.claude/settings.json`. Verified with a repo that has none.
- `--permission-mode dontAsk` alone is **not enough**: real claude ran `echo hi` through Bash although Bash was not allowed (it auto-approves read-only commands). Fix: shell tools that are not explicitly allowed are passed to `--disallowedTools`. After the fix claude answers "No such tool available: Bash".
- `--strict-mcp-config` on every run: headless agents otherwise inherit all 25 user MCP servers.
- Tree kill uses `taskkill /T /F`. The first version of the stop test was decorative: Node puts children in a kill-on-close job object, so a plain kill also took the grandchild down. The fake now spawns its grandchild `detached`, and the test fails with a plain kill (mutation run below).
- Fixture `spike-run.jsonl` is a real recorded run, sanitised (paths replaced, large fields dropped; grep for user name/email returns 0).

## How to verify
```bash
pnpm test
# mutation: replace taskkill with process.kill in src/process-tree.ts → the stop test must fail
node <scratchpad>/real-run-check.ts <repo-without-settings>   # real claude, model sonnet
```

## Result
```
✓ buildClaudeArgs > never passes a permission bypass flag or mode
✓ buildClaudeArgs > enforces blocking file-tool access outside the working directories
✓ buildClaudeArgs > denies shell tools that are not explicitly allowed, so read-only commands cannot slip through
✓ startClaudeRun > delivers the prompt over stdin, including quotes, newlines and a leading dash
✓ startClaudeRun > stop kills the agent and every process it started
✓ parseStreamLine on a recorded Claude Code 2.1.332 run > reports the blocked outside write with its reason
```
Mutation (plain kill instead of tree kill):
```
=== MUTANT (plain kill):
     × stop kills the agent and every process it started 5003ms
      Tests  1 failed | 6 passed (7)
=== ORIGINAL (taskkill /T):
      Tests  7 passed (7)
```
Real claude, before the shell-deny fix:
```
{"kind":"tool-call",...,"toolName":"Bash","inputSummary":"{\"command\":\"echo hi\",...}"}
{"kind":"tool-result",...,"isError":false,"summary":"hi\n..."}
```
After the fix:
```
{"kind":"permission-denied","toolName":"Write","reason":"Writes outside the working directories are blocked (permissions.blockWritesOutsideWorkingDirectories). ..."}
{"kind":"tool-result",...,"isError":true,"summary":"<tool_use_error>Error: No such tool available: Bash. Bash is disabled for this session, in subagents as well as here.</tool_use_error>"}
ls: cannot access '/c/Users/DRT-PD3/outside-2.txt': No such file or directory
```
- C4 — PASS: parser tests on the recorded run (session id, cost 0.3385298, turns 5).
- C6 — PASS: bypass test above.
- E1 — PASS: stdin test above.
- E2 — PASS: tree-kill test passes, fails under mutation.
- E3 — PASS: real-run output above.

## Not done / follow-ups
- When a scoped Bash rule is allowed (e.g. `Bash(npm test *)`), claude's read-only auto-approval applies to other read-only commands too. Whether those can read outside the project is untested; matters for the agent-roles phase.
