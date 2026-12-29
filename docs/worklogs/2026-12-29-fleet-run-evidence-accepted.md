# Evidence Agent Fleet makes itself counts, and no person is asked about it

Date: 2026-12-29 · Status: DONE

## Problem
A task stopped in round 1 of 8 with its code finished. Agent Fleet had run the whole test suite itself and it passed, but the goal check kept asking the developer for that output, which the developer is told not to make. The diagnosis then blamed the wording of the task, the review never ran, and a person was asked to choose.

## Causes
1. A gate that byte-compiles Python (`python -m compileall`) was read as a gate that may run tests. So "the whole test suite passes" seemed to need a second suite, and the criterion was left to the developer. Every task of such a repository had this.
2. The developer's instructions said Agent Fleet runs that gate. The goal did not say so.

## Decisions
- `compileall` and `py_compile` are known to run no tests, also when they are given the tests folder. An unknown gate such as `make check` still counts as one that may.
- The goal names the gates Agent Fleet runs for a criterion the developer shares, and says their missing output does not hold the goal.
- The diagnosis now says whether the output of those gates was the only thing missing (`Only gate output missing: yes`). Only then, with nothing for a person to choose and nothing reviewed yet, a diagnosis of "spec" goes to the review once. A real question still reaches the person. The verifier tests every criterion there, so nothing is accepted without a check. If the review blocks and the developer ends the same way again, the person is asked as before.

## Result
```
fleet-run-evidence-accepted.test.ts   11 passed (first version of this change: a real question skipped the person)
vitest (whole repository)             1853 passed, 4 timed out on a busy machine (5 s limit)
the files of those 4, on their own    29 passed
typecheck, lint                       clean
```
