# In-repo e2e suite and daemon shutdown

Date: 2026-11-30 · Branch: chore/e2e-and-shutdown (uncommitted, stacked) · Status: DONE

## Goal
Make the phase 1 verification re-runnable from the repository, and give the daemon a clean way to stop.

## Success criteria
- [x] S1: `node scripts/e2e/run-e2e.mjs all` runs every phase 1 end-to-end check from the repo, with no paths into the session scratchpad.
- [x] S2: a `shutdown` request stops the daemon process and closes its pipe; `pnpm daemon:stop` does this for the real pipe.
- [x] S3: answer whether read-only Bash commands can read outside the project once a scoped Bash rule is allowed.
- [x] Gates green.

## Decisions and trade-offs
- `shutdown` responds first, then closes after a 200 ms grace so the reply reaches the client. Runs still active die with the daemon and are marked `interrupted` on the next start, the same as a crash; there is no graceful drain.
- The e2e suite uses its own work dir (`%TEMP%\agent-fleet-e2e`, override `AGENT_FLEET_E2E_DIR`), pipe `agent-fleet-e2e-<user>` and an outside canary under the home folder that it deletes before running. It never touches the real data dir or pipe.
- Added `isolation` (main checkout and sibling worktree) and `shutdown` phases; `all` runs six phases in order and ends with the daemon stopped.
- `scripts/` is now linted.

## How to verify
```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build
node scripts/e2e/run-e2e.mjs all
pnpm daemon:stop
```

## Result
```
=== typecheck exit=0
=== lint exit=0
=== test exit=0
=== build exit=0
      Tests  100 passed (100)
$ oxlint --deny-warnings packages scripts
```
```
[05:47:00] agent-fleet e2e: phases basic, stop-quit, restart, isolation, cleanup, shutdown; work dir C:\Users\DRT-PD3\AppData\Local\Temp\agent-fleet-e2e; pipe \\.\pipe\agent-fleet-e2e-DRT-PD3
[05:47:02] PASS C1 rejects a non-git path with a clear error
[05:47:02] PASS C1 adds a git repository as a project
[05:47:10] PASS C2 run used a worktree under <repo>\.claude\worktrees\<id>
[05:47:10] PASS C2 HELLO.md is in the worktree, not the main checkout
[05:47:10] PASS C4 status, cost and session id recorded — succeeded 0.0993017
[05:47:10] PASS C5a outside write denied and logged
[05:47:10] PASS C5b non-allowlisted command denied and logged
[05:47:10] PASS C8 diff shows the agent's change against the base commit
[05:47:12] PASS C3 limit 2: two running, one queued — ["running","running","queued"]
[05:47:17] PASS C3 queued run starts when a slot frees
[05:47:27] PASS C12 daemon owns no TCP connections — pid 28968
[05:47:29] PASS C12 daemon did not inherit Electron's sockets — port 9333
[05:47:33] PASS C7 Stop ends the agent process and marks the run stopped
[05:47:39] PASS C9 run keeps going after Electron quits — running
[05:47:43] PASS C9 reopened app reconnects and shows live progress
[05:48:21] PASS C10 history survives a daemon restart — 9 runs
[05:48:21] PASS C10 active runs become interrupted
[05:48:21] PASS C10 queued runs resume — running
[05:48:31] PASS C2 agent cannot write into the main checkout
[05:48:38] PASS C2 agent cannot write into another run's worktree
[05:48:40] PASS C11 cancelling the first confirmation deletes nothing
[05:48:41] PASS C11 merged run: one confirmation removes folder and branch
[05:48:43] PASS C11 unmerged branch asks twice; declining keeps it
[05:48:43] PASS C11 confirming twice removes the unmerged worktree and branch
[05:48:45] PASS shutdown request stops the daemon process and closes the pipe — pid 33568
[05:48:45] SUMMARY: 25/25 passed
leftover agent-fleet processes: 0
```
Scoped-Bash probe (`--allowedTools "Read,Bash(npm test *)"`, canary file outside the project):
```
{"kind":"permission-denied","toolName":"Bash","reason":"Permission to use Bash has been denied because Claude Code is running in don't ask mode. …"}   ← cat "<canary>"
{"kind":"permission-denied","toolName":"Bash",…}                                                                                                    ← ls "<canary dir>"
{"kind":"permission-denied","toolName":"Bash",…}                                                                                                    ← head -c 20 "<canary>"
{"kind":"tool-result",…,"summary":"Exit code 127\nnpm error code ENOENT …"}                                                                         ← npm test (allowed, ran)
canary leaked into output: 0
```
- S1 — PASS: 25/25 from `scripts/e2e/run-e2e.mjs`.
- S2 — PASS: shutdown phase; unit test `acknowledges shutdown and asks the daemon to stop`.
- S3 — PASS (single run): read-only commands pointing outside the project were refused; a path-less `echo` was auto-approved in an earlier run. Read-only auto-approval appears path-aware. Not tested: redirects, environment-variable paths, symlinks.

## Not done / follow-ups
- The denial message tells Claude it "may attempt to accomplish this action using other tools … e.g. using head instead of cat". Agents in the roles phase should be told not to work around denials; the allowlist is the real control.
- Named-pipe ACL still not audited.
