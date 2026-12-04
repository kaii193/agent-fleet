# Developer agents could not run any command after Claude Code 2.1.336

**Status:** DONE.

## Goal

The gofind-method task `18620e78` failed its goal because every Bash call of its developer was denied ("Permission to use Bash has been denied because Claude Code is running in don't ask mode"), although the agent may run any command (`"*"`). The same happened to a plain `node -e`. Claude Code had updated itself to 2.1.336. Trying the daemon's settings one part at a time showed the cause:
```
noSettings       -> RAN-OK
blockReadsOnly   -> DENIED
blockWritesOnly  -> RAN-OK
envDenyOnly      -> RAN-OK
daemonFull       -> DENIED
```
`blockReadsOutsideWorkingDirectories: true`, which Agent Fleet sends with every run, now denies every shell command in dontAsk mode. From the update on, no developer agent could run a test, a script or a check.

## Success criteria

- C1 A developer allowed any command, or a listed command, runs it with the daemon's real arguments on the installed Claude Code.
- C2 git writes stay denied, and the Read tool still cannot read `.env`.
- C3 Runs without shell access keep reads blocked outside their working directories.
- C4 Gates pass.

## Result

C1, C2 (`node scripts/e2e/claude-permission-check.ts`, real Claude Code with haiku, arguments built by `buildClaudeArgs`):

before the change:
```
Claude Code 2.1.336 (Claude Code)
FAIL a developer allowed any command can run a shell command with the daemon's real settings — DENIED
FAIL a developer allowed a listed command can run it — DENIED
PASS git writes stay denied for a developer allowed any command — DENIED
PASS the Read tool still cannot read .env — DENIED
2/4 checks passed
```
after:
```
PASS a developer allowed any command can run a shell command with the daemon's real settings — RAN-OK
PASS a developer allowed a listed command can run it — RAN-OK
PASS git writes stay denied for a developer allowed any command — DENIED
PASS the Read tool still cannot read .env — DENIED
4/4 checks passed
```
C3: a run whose tools include no shell keeps `blockReadsOutsideWorkingDirectories: true`; the existing unit test for that still passes.

C4: typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)` · acceptance-check 10/10 · recovery-check 25/25 · rescue-check 19/19.

## Trade-off

A run with shell access no longer has reads outside its working directories blocked for the Read tool. Through the shell it could already read anywhere, so this removes no real protection that was working. `.env` stays denied to Read and Edit, and writes outside the working directories stay blocked.

## Follow-ups

- Run `claude-permission-check` after every Claude Code update: it is the check that catches this.
