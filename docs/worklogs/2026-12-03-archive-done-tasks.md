# Archive done tasks

**Status:** DONE in code and checks. The Done column has not been looked at in the running app yet.

## Goal

The Done column keeps only what still needs attention, so it stays short after months of use. Nothing is deleted: documents, pull request links and history stay, and archived tasks can be found again.

## Success criteria

- C1 A done task is hidden from the board when one of these holds:
  - a person archived it;
  - it is a part of a feature that is itself done;
  - it has no open pull request and its last change is more than 7 days old.
  A done task with an open pull request always stays visible.
- C2 Hidden tasks sit behind an "Archived (N)" toggle at the end of the Done column, and under an "Archived" stage filter in the List view.
- C3 A person can archive a done task at once, and undo it. A task that is not done cannot be archived.
- C4 Finished features leave the feature strip by the same rule.

## Changes

- Task gets `archivedAt` (state default `null`). New daemon methods: `archiveTasks` and `unarchiveTasks`.
- `task-archive.ts` holds the rule (C1). The board, the List view and the feature strip all use it.
- The task detail has an **Archive** / **Unarchive** button for done tasks.

The 7 days are counted from the task's last update. While a pull request is open, the landing check updates the task on every sweep, so in practice the 7 days start when the pull request is merged or closed.

## Result

C1 (rule check against the real `isArchived`):
```
PASS done yesterday stays on the board
PASS done 8 days ago is archived
PASS old but its pull request is still open stays
PASS archived by hand is archived at once
PASS a part of a finished feature is archived
PASS a part of a feature still in review stays
PASS a stopped task is never archived
```

C3 (`scripts/e2e/recovery-check.ts`):
```
PASS a done task can be archived and restored, and a task that is not done cannot be archived — archived=2026-12-03T02:50:21.370Z restored=null refused=Task t003-0000-0000-0000-000000000000 is failed, not done
17/17 checks passed
```

C2, C4: type-checked and wired; not yet seen in the running app.

Gates: typecheck Done for all packages, lint exit 0, Tests 138 passed.

## 0.1.7: Opus where it pays off

The cost report over 202 runs, about $147 at API prices, showed:
- dev 42%, $0.76 a run on Sonnet;
- review 36%: Opus $1.64 a run, Sonnet $0.56;
- plan 15%, mostly the old Architect;
- diagnose 4%, $0.21 a run.

The person chose Opus for the two cheap steps that decide the most:
- Diagnosis always runs on `opus`: `ROLE_MODELS` in `orchestrator.ts` takes precedence over the agent's model. One right diagnosis saves a whole dev round.
- The deep reviewer (the last gate for features and high-risk tasks) is set to `opus` in gofind-method `agent-fleet/team.json`. The running daemon reloaded the file live: `team … no error`, `deep-reviewer opus`.
- Developers stay on Sonnet.

```
PASS diagnosis runs on Opus while developers keep their agent's model — dev:default diagnose:opus review:default
18/18 checks passed
```
Gates: typecheck 0 errors, lint exit 0, Tests 138 passed.
