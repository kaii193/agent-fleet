# Task pipeline: plan → approval → dev per repo → review → gather

Status: DONE (with one known gap, see Deferred)

## Goal
A task flows through these stages with no human input, except approving the plan:
1. The planner writes `plan.md` and `order.json`.
2. You approve, reject, or request changes.
3. One dev agent runs per repository, in the planned order.
4. A reviewer writes `review.md`.
5. Every dev run is gathered into the `fleet/<timestamp>` branch of its repository.

## Success criteria
1. When planning finishes, the task is in `awaiting-approval` and its `repoOrder` comes from `order.json`.
2. After approval, dev runs follow `repoOrder`. When the review run finishes, the task is in `done`.
3. Each dev run is gathered: `mergeState=merged`, and its worktree is removed.
4. The plan and review worktrees are removed, and master is untouched.
5. Two parallel runs that edit the same line are both gathered, with one resolver run in between.
6. typecheck, lint, and tests all pass.

## Result
`node scripts/e2e/task-flow-check.mjs` ran with Sonnet on two repos (be, fe) and a workspace AGENTS.md:
```
[08:31:29] task d5b9b45b created, stage=planning
[08:31:47] after planning: stage=awaiting-approval order=[["be"],["fe"]] reason=null
[08:32:41] after approval: stage=done reason=null
[08:32:41]   plan    be succeeded cost=$0.145 gather=null into=null worktree=removed
[08:32:41]   dev     be succeeded cost=$0.153 gather=merged into=fleet/20261130-0832 worktree=removed
[08:32:41]   dev     fe succeeded cost=$0.156 gather=merged into=fleet/20261130-0832 worktree=removed
[08:32:41]   review  be succeeded cost=$0.129 gather=null into=null worktree=removed
[08:32:44]    fleet/20261130-0832 changed:  1 file changed, 9 insertions(+)
[08:32:45]    worktrees: 2 · master status: ""
[08:32:45]    fleet/20261130-0832 changed:  1 file changed, 2 insertions(+)
[08:32:45]    worktrees: 2 · master status: ""
[08:32:45] be API.md on gather branch mentions /health: true
[08:32:45] fe README.md on gather branch mentions /health: true
```

`node scripts/e2e/parallel-gather-check.mjs` ran two parallel runs that edit the same line of `config.md`:
```
[08:34:08] A                    succeeded gather=merged into=fleet/20261130-0833 worktree=removed
[08:34:08] B                    succeeded gather=merged into=fleet/20261130-0833 worktree=removed
[08:34:08] resolver(4ba8bab2)   succeeded gather=merged into=fleet/20261130-0833 worktree=removed
gather branch config.md: timeout: 60 / retries: 3 / log_level: debug
[08:34:10] master untouched: true · status ""
```

Gates:
```
lint exit=0
typecheck exit=0
      Tests  138 passed (138)
```

## Deferred
- The review does not gate the gather. The reviewer flagged a blocking finding ("API.md documents an endpoint that does not exist"), but the task still went to `done` and was gathered. A verdict should hold the task for a human.
- Dev agents have no Bash, so they cannot run repository tests.
