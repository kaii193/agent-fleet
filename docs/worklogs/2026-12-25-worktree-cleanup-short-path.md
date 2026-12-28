# Worktree cleanup and stack-reference tests pass on the Windows CI runner

Date: 2026-12-25 · Status: PARTIAL: C1 to C5 pass; the full gates run in Agent Fleet and on GitHub, not in this session

## Goal

Deleting a run's worktree works when its path is a Windows short name or a junction, a slow runner does not fail the stack-reference test, and the release check notices a commit title that reaches `cmd.exe` or PowerShell.

## Success criteria

- C1 A locked worktree, git's record and its branch are gone when the repository is given by a short name or a junction.
- C2 An unmerged branch is not deleted without confirmation, with those spellings too, and nothing changes.
- C3 Another worktree keeps its folder, lock and branch.
- C4 The test of a corrected stack reference has its own timeout of 30000 ms; no other test and no global timeout changes.
- C5 "no title ran as a command" fails when a title reaches `cmd.exe` or PowerShell, and passes on the present code.
- C6 Typecheck, lint and the whole test suite pass.

## Decisions and trade-offs

- `git worktree list` prints the real long path. The old code compared it with the caller's text, found no match and left the lock, so `git worktree prune` kept the record and `git branch -D` failed. Both sides are now resolved to their real path. The temporary folder of the tests is not changed, because the fault was in the product.
- A path that no longer exists is resolved from its nearest existing folder. The run's own locked record is therefore also unlocked when its folder was removed by hand.
- `realpath` from `node:fs/promises` expands short names; `fs.realpathSync` does not.
- If a drive has no short names, the short-name tests use a junction instead.
- The tests read a short name with `execSync`, which runs the text through `cmd.exe`. `execFileSync` with `windowsVerbatimArguments` also worked, but its types do not have that option, so `pnpm typecheck` failed with TS2769.
- The leak check covers a title passed on its own. All titles joined into one PowerShell command could be refused as a whole.

## How to verify

```bash
node node_modules/vitest/vitest.mjs run packages/daemon/test/worktree-cleanup-short-path.test.ts packages/daemon/test/worktree-cleanup.test.ts
node scripts/e2e/release-workflow-check.mjs
```

Run the first command again with `TEMP` and `TMP` set to the short name of a folder with a long name, as on the CI runner.

## Result

```
Before the fix, normal TEMP       8 failed | 6 passed (14)
Before the fix, short TEMP       10 failed | 4 passed (14)   run-merged and run-confirmed fail as on CI
After the fix, normal TEMP       14 passed (14)
After the fix, short TEMP        14 passed (14)
release-workflow-check.mjs       103/103 checks passed
```

In two temporary clones with a deliberate leak, one into `cmd.exe` and one into PowerShell:

```
FAIL 7 no title ran as a command — files named pwned: pwned
101/103 checks passed
```

With only the two older titles, the same leaks passed 103/103.

- C1, C2, C3 — PASS: the 14 tests, and an isolated daemon that answered `deleteRunWorktree` over its pipe for both spellings.
- C4 — PASS: a script reads 30000 for that test and none for the other three.
- C5 — PASS: the lines above.
- C6 — NOT RUN here: Agent Fleet runs the gates. Before the TS2769 fix, its lint and whole suite (630 tests) passed and typecheck failed only on that error. After the fix, 11 related daemon test files pass (135 tests).

## Not done / follow-ups

- The result on GitHub's Windows runner is known only after CI runs on the pull request.
