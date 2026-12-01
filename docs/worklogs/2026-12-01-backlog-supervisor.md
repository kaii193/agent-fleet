# Backlog, scheduler and supervisor (phase A), plus worktree preparation (A0)

Status: PARTIAL. Scheduling and readiness work. A dependent task cannot see its dependency's work until that work has landed in the target branch, which is phase C.

## Goal
The user prepares tasks. A supervisor pulls them by priority and dependency, checks that each is ready (a goal plus a proof the repository's developer can run), picks the workflow from the risk, and agents run them without a person, except for high-risk work.

Decisions (from the user):
- The task store lives inside Agent Fleet.
- The supervisor is a scheduler plus a readiness agent.
- Code lands by PR plus auto-merge after CI.
- High risk always needs a person.

## A0: worktree preparation
Criteria:
1. Ignored dependency folders listed in `team.json` (`repositories[].link`) are linked into each run worktree.
2. `pnpm lint` runs in an mvp worktree.
3. Deleting the worktree leaves the original folders intact.
4. A folder that git does not ignore is refused.

Result on the real mvp (no agent):
```
linked: node_modules, apps/go-find-web/node_modules, libs/chat-contract/node_modules, libs/pms-billing-contract/node_modules
git status in worktree (links must not show up): ""
pnpm lint in worktree: exit=0
deleted: deleted · worktree gone=true
  node_modules: entries before=1218 after=1218 INTACT   (and the other three: 2/2 INTACT)
temporary branch left behind: none
```
End to end with an agent (`scripts/e2e/worktree-prep-check.mjs`):
```
task stage=done goal=met gather=merged into=fleet/20261201-0256
test output: ["✔ hello ✔ shout ℹ tests 2 ℹ pass 2 ℹ fail 0"]
files changed on fleet/20261201-0256: "app.mjs" · node_modules committed=false
run worktree removed=true · shared deps intact=true
```
A spike first confirmed that `git worktree remove --force` does not delete through a junction. The links are still removed before every worktree removal.

## A: backlog and supervisor
Criteria:
1. New tasks go to the backlog.
2. The scheduler starts them by priority, only once their dependencies are done, within the free slots.
3. A task that is not ready goes to "needs input" with the reason.
4. Fixing the task through MCP `update_task` sends it back and it runs.
5. A ready task runs the workflow mapped to its risk.

Result (`scripts/e2e/backlog-check.mjs`, real agents, Sonnet, 2 slots):
```
03:03:34 T3 vague -> checking            (P0 checked first)
03:03:37 T1 multiply -> checking
03:03:40 T3 vague -> needs-input (The task says only "Improve it" and gives no goal or acceptance check … must give a pass/fail check the developer can run with `node --test` …)
03:03:40 MCP update_task -> isError=false … "stage": "backlog"
03:03:43 T3 vague -> checking
03:03:43 T1 multiply -> developing [Quick, low]
03:03:49 T3 vague -> developing [Quick, low]
03:04:01 T3 vague -> done [Quick, low]
03:04:01 T1 multiply -> done [Quick, low]
03:04:01 T2 divide -> checking            (only after T1 was done)
03:04:11 T2 divide -> needs-input (`multiply` doesn't exist in calc.mjs, which only has `add` …)
T2 started after T1 finished: true
```

Finding: T1's work had only been gathered into the `fleet/` branch, while T2's worktree starts from the main checkout. The supervisor correctly refused to start T2, but dependent tasks cannot progress yet. The fix is phase C:
- a dependency counts as done only once its PR has merged into the target branch;
- every task worktree starts from the freshly fetched target branch, not from whatever branch the main checkout has.

Gates:
```
typecheck=0
lint=0
      Tests  138 passed (138)
```

## Deferred
- Phase C: landing (branch named by the repository's CI rules, PR, auto-merge after CI, high risk stops at the PR), plus the dependency and base-branch semantics above.
- Phase B: a blocking review goes back to the developer until clear (with a cap), and a `proof.md` per task.
- No automated tests for the scheduler or the readiness verdict parser, per the user's instruction.
