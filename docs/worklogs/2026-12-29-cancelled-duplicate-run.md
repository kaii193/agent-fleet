# A cancelled duplicate CI run no longer reads as a failure

Date: 2026-12-29 · Status: DONE

## Problem
GitHub started the workflow twice for one commit and cancelled the first run. All five checks passed in the second run, but the PR worker counted the five cancelled ones, found an empty log, and asked for a person.

## Decision
A cancelled check is left out when a later run of the same check, in the same workflow, exists on that commit. With no later run, or when the times are not known, it still counts as failing.

## Result
```
cancelled-duplicate-run.test.ts   9 passed
vitest (whole repository)          1840 passed, 6 failed on a busy machine (5 s limit)
the files of those 6, on their own 40 passed
typecheck, lint                    clean
```
