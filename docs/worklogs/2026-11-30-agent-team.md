# Agent team: agents with skills, and workflows

Status: DONE

## Goal
Build the team in the UI. An **agent** has a role (Plan / Develop / Review), a model, a set of skills taken from `~/.claude/skills`, and extra instructions. A **workflow** is a linear list of steps (Plan → Develop → Review). Each step can be switched on or off, has an agent assigned, and can wait for approval. A task runs its workflow and then gathers the work into a `fleet/` branch.

Out of scope:
- Branching workflows (DAG).
- Restricting which skills an agent may invoke. Skills are named in the prompt, not enforced.
- Bash for dev agents.
- Moving the two new skills into a git repository.

## Success criteria
1. When there is no team yet, the daemon seeds one: Planner (gf-planning), Developer (gf-dev-from-plan), Reviewer (review-diff), and the workflow "Plan, approve, develop, review".
2. `listSkills` lists the skills installed in `~/.claude/skills`. Saving an agent that names a skill that is not installed is refused.
3. Invalid workflows are refused: a Review step without a Develop step, steps out of order, an agent whose role does not match its step.
4. Each run uses the model of the agent assigned to its step. When the agent has no model, the run uses the daemon default.
5. A review whose last line is not `Verdict: clear` stops the task for approval instead of gathering. Approving gathers the work. Rejecting keeps the dev worktrees.
6. "Request changes" is accepted only while a plan is waiting for approval.
7. typecheck, lint, and tests all pass.

## Result
`node scripts/e2e/task-flow-check.mjs` ran with real agents, Sonnet as the default. It ran two tasks at the same time:
- the default workflow on be+fe;
- a custom workflow, "Develop and review": Fast dev (haiku, no skills), then Strict reviewer (review-diff, waits for approval).

```
[08:49:00] skills installed: 74; default agents: Planner(plan:gf-planning), Developer(dev:gf-dev-from-plan), Reviewer(review:review-diff)
[08:49:00] default workflow "Plan, approve, develop, review": plan* > dev > review
[08:49:00] review-only workflow rejected: "saveWorkflow failed: A Review step needs a Develop step to review"
[08:49:19] standard after plan: stage=awaiting-approval step=0 order=[["be"],["fe"]] reason=null
[08:49:22] quick after review: stage=awaiting-approval step=1 verdict=clear reason=null
[08:49:22] quick request changes on a review refused: "requestTaskChanges failed: Changes can only be requested on a plan; approve or reject the review instead"
[08:50:01] standard after review: stage=done step=3 verdict=clear reason=null
[08:50:04]   standard plan   be succeeded model=claude-sonnet-5-5 skills=[{"skill":"gf-planning"}] gather=null worktree=removed
[08:50:04]   standard dev    be succeeded model=claude-sonnet-5-5 skills=[{"skill":"gf-dev-from-plan","args":"plan_path=...plan.md"}] gather=merged worktree=removed
[08:50:04]   standard dev    fe succeeded model=claude-sonnet-5-5 skills=[{"skill":"gf-dev-from-plan","args":"plan_path=...plan.md"}] gather=merged worktree=removed
[08:50:04]   standard review be succeeded model=claude-sonnet-5-5 skills=[{"skill":"review-diff"}] gather=null worktree=removed
[08:50:04]   quick    dev    fe succeeded model=claude-haiku-5-5 skills=[] gather=null worktree=kept
[08:50:04]   quick    review fe succeeded model=claude-sonnet-5-5 skills=[{"skill":"review-diff"}] gather=null worktree=removed
[08:50:04] quick final stage=rejected
[08:50:04] be:  1 file changed, 5 insertions(+) · contact line gathered=false · master clean=true
[08:50:04] fe:  1 file changed, 2 insertions(+) · contact line gathered=false · master clean=true
```

The first run showed that "invoke … when it applies" was too weak: Strict reviewer did not call review-diff. The prompt now says to invoke the skill before starting the work, and the run above is the re-run with that change.

Both agents returned `clear`, so the blocking path was not reached with a real agent. Instead, `readReviewVerdict` was checked directly:
```
"x\nVerdict: blocking" -> blocking
"x\n**Verdict: clear**\n" -> clear
"x\nverdict: Clear" -> clear
"no verdict line" -> null      (null also stops the task for approval)
"Verdict: blocking because y" -> null
```

Skill catalog after the UTF-8 BOM fix: `74 skills, none without description`.

UI screenshots of the Team tab, the agent editor, the workflow editor, and Tasks with the workflow and verdict were checked by eye with an isolated daemon.

Gates:
```
typecheck=0
lint=0
      Tests  138 passed (138)
```

## Deferred
- Skills are named in the prompt, not enforced. Assigning a skill does not stop the agent from using other installed skills.
- The workflow cannot loop back after a blocking review, for example by sending the review to the developer automatically. For now a human approves or rejects.
- No automated tests were added for team.ts or the workflow paths in task-coordinator, per the user's instruction.
- The two new skills (`write-requirement`, `review-diff`) live only in `~/.claude/skills`. They are not committed to the kaii-skills repository.
