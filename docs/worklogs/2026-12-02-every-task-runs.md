# A task that enters the system runs to its pull request

**Status:** in progress. Items 1 and 2 are DONE (below); 3 (start with Windows) and 4 (notify the person) follow.

## Goal

"chỉ cần đảm bảo task vào hệ thống là task chắc chắn implement" — once a task is created, and not held by a person, it runs until its pull request without anyone's input. The only person gate left is merging the pull request.

## Success criteria

1. When the Supervisor finds a task unclear, the task still runs. It gains a plan step (feature parts too), and the planner is told the gaps to resolve from the code, with every decision recorded under Open Questions.
2. A crashing run is retried up to 3 times, one sweep apart. A planner that writes no plan, or an invalid repository order, is retried the same way instead of stopping the task.
3. Agent Fleet starts when the person logs in to Windows.
4. A Windows notification appears when a task truly stops (needs the person) and when a pull request is ready to merge.

## 1 and 2: done

- `finishReadinessCheck` no longer parks. On "needs-input" or no verdict, the task goes to Queued with `isUnclear: true` and the note "Not clear yet; a planner resolves it before development: …".
- `begin` adds the plan step from the Standard workflow when the task is unclear and its workflow has none.
- `startPlanning` passes the gaps to the planner.
- `MAX_AUTOMATIC_RETRIES` is now 3. The four planning failures call `failRetryably` instead of `parkAtCurrentStep`.

Check: `node scripts/e2e/epic-check.ts`. A new task "Vague fix" gets "needs-input" from the fake Supervisor.

```
without the change: FAIL a task the supervisor finds unclear still runs … — on-hold plan="" steps=
with the change:    PASS a task the supervisor finds unclear still runs: planned with the gaps, then implemented and landed — done plan="# Plan\n\nGaps resolved: yes\n" steps=plan>dev
24/24 checks passed (two runs)
```

Gates: typecheck clean, lint exit 0, `Tests 138 passed (138)`, recovery-check 6/6, restart-resume-check PASS.
