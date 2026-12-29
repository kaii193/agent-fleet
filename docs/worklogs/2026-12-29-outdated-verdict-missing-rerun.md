# An outdated result still holds the merge for criteria that were not run again

Date: 2026-12-29 · Status: DONE

## Goal
When the PR worker drops a stopped task's blocking result because it is about older work, each criterion that was never run again still holds the merge. That result was the only thing holding them: a criterion the verifier did not find met has no entry in `proofChecks`.

## Success criteria
- V1: newer commit, CI passing, review clear, and a criterion without a proof check (an empty list, or only the first of two run again): no merge, with the reason "1 tiêu chí chưa được chạy lại".
- V2: the worker still merges when every criterion was run again and passed; a manual criterion is not counted as one that was not run again; a criterion that failed its rerun still holds the merge.

## Decisions and trade-offs
- Missing criteria count only when the result is dropped as outdated. `unprovenReasonsOf` stays as it is, because a clear task without proof checks stays proven.
- The host now returns the reasons that remain instead of yes or no: the worker does not see the task's criteria.
- A criterion reworded so much that its key differs counts as missing and waits for a person.

## Result
```
outdated-verdict-missing-rerun.test.ts    2 passed (new; both fail without the change, because a merge happens)
outdated-verdict-kept-behaviour.test.ts   3 passed (new; also pass without the change)
outdated-task-verdict, merge-reasons      15 passed, files unchanged
typecheck, lint, whole suite              not run here; Agent Fleet runs them
```
