# Let plan and review runs use Edit on their own files

**Status:** DONE in code. Not yet live: the running daemon picks this up on its next restart.

## Goal

Plan and review runs were allowed Write but not Edit. The agents wrote `plan.md` or `review.md`, then tried to change a few lines with Edit. Every Edit was denied ("don't ask mode"), and the agent retried and finally rewrote the whole file, paying for wasted turns.

Run logs with denied Edit calls:

| Run | Role | Denied Edits | Cost |
|---|---|---|---|
| bcf9e8be | plan | 5 | $3.72 |
| aed28726 | plan | 9 | — |
| 1b7e41ae | plan | 1 | $2.58 |
| bb67c450 | plan | 1 | $3.40 |
| f22e5fb0 | review | 5 | $1.49 |

## Not in scope

- Models, workflows and the self-review step: these are unchanged.

## Success criteria

1. `ROLE_TOOLS.plan` and `ROLE_TOOLS.review` include `Edit`. `supervise` stays read-only.
2. Typecheck, lint and tests pass.
3. After the daemon restarts, a new plan or review run logs no `permission-denied` for Edit. This is checked on the next real run.

## Trust boundary

Write already lets these runs overwrite any file they can reach: the worktree and the `--add-dir` directories. Edit adds no new reach. "Do not change any code" is still enforced only by the prompt and by the review step, as before.

## Result

```
orchestrator.ts:142-147
  supervise: [...READ_TOOLS, "Skill"],
  plan: [...READ_TOOLS, "Edit", "Write", "Skill"],
  dev: [...READ_TOOLS, "Edit", "Write", "Skill"],
  review: [...READ_TOOLS, "Edit", "Write", "Skill"],
pnpm -s typecheck -> no errors
pnpm -s lint      -> exit 0
pnpm -s test      -> Tests  138 passed (138)
```

Criterion 3 is pending until the daemon restarts.
