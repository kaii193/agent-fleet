# Orchestrator tests do not depend on how fast PowerShell answers

Date: 2026-12-28 · Status: DONE in code; C1 to C3 checked here, C4 is left to the gates

## Goal

One slow test no longer stops a release on a slow Windows machine. The first automatic release stopped because an orchestrator test ran the real PowerShell process scan and passed vitest's limit of 5 seconds.

## Success criteria

- C1 With a PowerShell that needs 8 seconds, every test in `orchestrator.test.ts` passes within the usual limit and never calls PowerShell.
- C2 A real daemon that was killed still ends the old agent and its child before the agent resumes, and leaves unrelated processes alone.
- C3 The real probes are still tested with real PowerShell and the same assertions, with a time limit of their own.
- C4 Typecheck, lint and the whole suite pass, with the common time limit unchanged.

## Decisions and trade-offs

- The test harness passes a fake scan through `endRunProcesses`, a dependency the orchestrator already had. No file in `packages/daemon/src/` changed.
- The two `processStartedAt` tests in `run-watchdog.test.ts` also call real PowerShell, so they got a limit of 60 seconds, as the scan test in `run-processes.test.ts` already had.
- The check builds its slow PowerShell as a temporary `.exe`: without a shell, `execFile("powershell")` does not find a `.cmd`. It first proves that the slow one is found, or a pass would mean nothing.

## How to verify

```bash
node scripts/e2e/slow-powershell-check.mjs
node scripts/e2e/resume-after-restart-check.ts
pnpm exec vitest run packages/daemon/test/run-processes.test.ts packages/daemon/test/run-watchdog.test.ts
```

## Result

```
before the change:  FAIL ... Test timed out in 5000ms, 1 call   1/3 checks passed
3/3 checks passed   slow-powershell-check.mjs (34 tests passed, 0 calls, about 1 second)
20/20 passed        resume-after-restart-check.ts
18 passed           run-processes.test.ts and run-watchdog.test.ts, none skipped
```

Typecheck, lint and the whole suite (C4) are run by Agent Fleet's gates, not in this session.

## Not done / follow-ups

- The automatic release on GitHub can only be seen after the merge.
