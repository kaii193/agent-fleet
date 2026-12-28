# Pull request 18 and master work together

Date: 2026-12-28 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

The review stop of pull request 18 works together with the "fix was pushed" status of `master`.

## Success criteria

- C1 No conflict marker is left and the code of both sides is there.
- C2 In review round 3, once the fix task pushed its commit, the status comment names both the pushed fix and the round, and nothing is merged.
- C3 When the follow-up task of a late review cannot be made, the pull request waits for a person with the reason.
- C4 A clear pull request still merges by itself.

## Decisions and trade-offs

- The only conflict was the end of `put()` in `pr-reviewer.ts`. It records `isFixPushed` and then passes the decision through `holdForFollowUp`, which stays the outermost gate.

## How to verify

```bash
pnpm exec vitest run packages/daemon/test/fix-pr-18.test.ts
node scripts/e2e/review-stop-check.ts
```

The first drives the real `PullRequestReviewer` with a fake GitHub, the second an isolated daemon and app with a fake `gh`. Neither calls a model.

## Result

```
4 passed              fix-pr-18.test.ts
1 failed | 3 passed   without isFixPushed: the C2 case
1 failed | 3 passed   without holdForFollowUp: the C3 case
55/55 checks passed   review-stop-check.ts
```

## Not done / follow-ups

- None.
