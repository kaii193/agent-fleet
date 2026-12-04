# Each repository's own rules for tasks, acceptance criteria and proof

**Status:** DONE.

## Goal

The journey follow-up task (`784fae62`) spent five check rounds and two diagnoses on proof ceremony: its own fake unit tests, a "failing before the change" run, two existing suites. Meanwhile the feature itself still failed: run by hand in its worktree, `scripts/check_journey_anchor.py` printed `followers=False tokens=477 FAIL` for question 1. The diagnosis said the opposite ("the real-model script prints PASS for all three questions"), because it believed the developer. The ceremony came from Agent Fleet's own prompt ("verify the change with unit tests you write").

The person's decisions:
- tests are written for the feature itself (for a journey question, a test asking that question and checking the journey block or answer);
- each repository keeps its own `gf-fleet-task` skill, and every task Agent Fleet writes or checks there follows that repository's conditions.

## Success criteria

- C1 The developer is pointed at `.claude/skills/gf-fleet-task/SKILL.md` in its working directory and follows it. Where it says nothing, it writes tests for the feature itself, on the code path the product really uses, and runs no whole suite.
- C2 The supervisor judges a task against that file first and names any "Done when" line that the goal and acceptance commands do not prove. The reviewer and the diagnosis judge proof by the same file.
- C3 The diagnosis gets the output of the acceptance commands and gates that Agent Fleet ran itself, and is told to treat the developer's claims as unverified. The Task Rescue Worker gets that output and the repository's rules.
- C4 `get_task_writing_guide` takes `repository`; that repository's own `gf-fleet-task` skill replaces the general one.
- C5 Gates pass.

## Result

C1, C3, C4 (`node scripts/e2e/acceptance-check.ts`):
```
PASS the developer is pointed at the repository's own rules and asked for tests of the feature itself
PASS the diagnosis gets the output Agent Fleet ran itself and is told not to trust the developer's claims — 1 diagnosis run(s)
PASS the task-writing guide uses the repository's own gf-fleet-task skill when it has one, and the general one otherwise — gf-write-requirement: GENERAL gf-write-requirement | gf-fleet-task: # Calc rules
13/13 checks passed
```
C2: the supervisor, reviewer and diagnosis prompt lines are type-checked; no e2e runs a supervisor.

C5:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- rescue-check 19/19 · recovery-check 25/25 · pr-review-check 31/31 · epic-check 25/25 · commit-identity-check 3/3 · restart-resume-check 4 PASS · sweep-check exit 0.

## Tests written from the acceptance criteria are kept

The person's rule: tests are written from the acceptance criteria and passing them is part of done, for UI tasks too. The dev prompt said to delete tests written only to check the work; it now says to write one or more tests per criterion (for a UI change, render the real component or page and assert what the user sees and can do), keep them in the repository so the gates run them again, and fix the code, not the test, when one fails.

```
PASS the developer is pointed at the repository's own rules and asked for tests written from the acceptance criteria, kept in the repository
13/13 checks passed
```

## Follow-ups

- Task `784fae62` now has `check_journey_anchor.py` as its acceptance command, so Agent Fleet runs the real-embedding check itself before every review.
- The repositories need their own `.claude/skills/gf-fleet-task/SKILL.md`; until then the general rules apply.
