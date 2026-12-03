# Model output counts as proof, and review-blocked pull requests get a fix or a person

**Status:** DONE

## Goal

**1. Model output counts as evidence.** Task #49 changed how a model routes questions, but its accuracy was never checked. The shared evidence rule said the developer "has no real services", and the developer prompt said a check needing real services is "not a failure". So an eval run against the real model could be excused instead of counted. Now a model that an allowed command calls (an eval script) counts: its summary lines are evidence, and a missed threshold means the goal is not met.

**2. Review-blocked pull requests.** The worker's check line said "8 merged, 1 blocked" without saying which pull request or why. A pull request blocked by the review (gofind-assistant#50, hook file without the executable bit) got no fix task and no notification. Now:
- review findings go through the same writer as CI failures. A fixable finding gets a fix task on the PR branch; an unfixable one goes to Needs you with what a person must do, which raises the desktop notification.
- the check line names every pull request that needs attention, with its reason.

Not in scope: the task-writing rules in gofind-method (the gf-fleet-task skill, team.json). Agent Fleet task 25bd1cde changes those.

## Success criteria

- C1 Every goal handed to a developer says that a model called by an allowed command counts, and that a missed threshold makes the goal not met. The developer prompts say the same.
- C2 A pull request the review blocks gets a fix task written from the review report.
- C3 A review finding no agent can fix (for example a file mode, which needs git) goes to Needs you with the reason, and no task is created.
- C4 The check line names each pull request that needs attention and why.
- C5 Gates pass.

## Result

C1 (`node scripts/e2e/recovery-check.ts`; this check now also requires "a threshold they miss makes the goal not met"):
```
PASS every goal handed to a developer carries the common evidence rules — 5 goal prompt(s)
24/24 checks passed
```

C2–C4 (`node scripts/e2e/pr-review-check.ts`):
```
PASS a pull request the review blocks gets a fix task written from the review report — Fix  on #14 · Review: Có lỗi crash khi input rỗng. · Agent Fleet fix task t019-000 created
PASS a review finding no agent can fix goes to Needs you with what a person must do — ["Agent Fleet cannot fix this on its own: Phải chạy git update-index --chmod=+x .githooks/pre-push; agent không chạy được git.","Review: Hook pre-push thiếu quyền thực thi."]
PASS the check line names each pull request that needs attention and why — app: 2 merged, 1 blocked, 1 needs-human — app#14 blocked: Review: Có lỗi crash khi input rỗng. · Agent Fleet fix task t019-000 created · app#15 needs-human: Agent Fleet cannot fix this on its own: Phải chạy git update-index --chmod=+x .g…
31/31 checks passed
```
The same run with `pr-reviewer.ts` stashed:
```
FAIL a pull request the review blocks gets a fix task written from the review report — undefined · Review: Có lỗi crash khi input rỗng.
FAIL a review finding no agent can fix goes to Needs you with what a person must do — ["Review: Hook pre-push thiếu quyền thực thi."]
FAIL the check line names each pull request that needs attention and why — app: 1 merged, 2 blocked
```

C5: typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)` · restart-resume-check 3 PASS.

## Follow-ups

- `merge mode also merges a clear pull request without CI` in pr-review-check failed once. It passed 2 of 2 runs without this change and 3 of 3 runs with it, so it is flaky; this change did not cause it.
- The fix-task writer gets the cases nobody can fix from a list in its prompt. "Something only git can record" was added to that list. The writer is a model, so a case missing from the list may still be judged fixable.
