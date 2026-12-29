# Pull request 27 and master work together

Date: 2026-12-29 · Status: DONE in code and checks; the repository gates are run by Agent Fleet

## Goal

The `conftest.py` rules of pull request 27 work together with the reviews that finish by themselves of `master`.

## Success criteria

- C1 No conflict marker is left in `README.md` and `pr-reviewer.ts`, and the content of both sides is there.
- C2 A saved review read by the old `conftest.py` rules is read again, one cut off by the usage limit is made again, and one with both gets both.
- C3 Of two pull requests on the same `conftest.py` the newer one waits, and is then reviewed with the `conftest.py` rules.
- C4 A `conftest.py` the pull request put back no longer holds it; another test config file still does.

## Decisions and trade-offs

- `load()` keeps both resets, because they are independent and one pull request can need both. A lost review also clears `reviewError`, as on `master`.
- C4 needed no code: it follows from `withHeadChanges` of `master` and the wider `isExistingTestChange` of pull request 27. No test covered it before.

## How to verify

```bash
pnpm exec vitest run packages/daemon/test/fix-pr-27.test.ts
```

It drives the real `PullRequestReviewer` with a fake GitHub and calls no model.

## Result

```
14 passed              fix-pr-27.test.ts
3 failed | 11 passed   load() without the block of pull request 27
4 failed | 10 passed   load() without the block of master
```

## Not done / follow-ups

- None.
