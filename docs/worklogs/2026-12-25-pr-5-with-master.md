# Pull request 5 and master work together

Date: 2026-12-25 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

The ready-made fix tasks and real stop reasons of pull request 5 work together with the default team, the default skills and the resume after a restart from `master`.

## Success criteria

- C1 No conflict marker is left and the code of both sides is there.
- C2 The end-to-end checks of both sides pass without a real model.
- C3 A default Developer in a repository without settings can still be given a task; a repository that says `landing: "local"` is still refused.

## Decisions and trade-offs

- `handoverFactsOf`, `gapsOfDraft` and `developerCommandsOf` changed outside the markers. The pull request had moved the intake facts there, without `acceptsLocalLanding` and `developerFor` from `master`. Removing only the markers would refuse every task in a repository without settings, while type checks and the earlier unit tests still pass.
- `editTask` goes through `applyTask`, like every other task action on `master`.
- `default-developer-intake.test.ts` guards this. Undoing each of the four places on its own makes it fail.

## How to verify

```bash
node scripts/e2e/fix-task-ready-check.ts
node scripts/e2e/skill-bundle-order-check.ts
node scripts/e2e/resume-after-restart-check.ts
node scripts/e2e/default-team-check.ts
pnpm exec vitest run packages/daemon/test/default-developer-intake.test.ts
```

## Result

```
64/64 checks passed             fix-task-ready-check.ts
PASS                            skill-bundle-order-check.ts
20/20 passed in 42.0 s          resume-after-restart-check.ts
PASS: 67 of 67 checks passed    default-team-check.ts
Tests  3 passed (3)             default-developer-intake.test.ts
```

- C1 PASS: no marker in the worktree.
- C2 PASS: the first three lines.
- C3 PASS: the last two lines.

## Not done / follow-ups

- None.
