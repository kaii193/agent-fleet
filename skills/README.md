# Agent Fleet skills

Every skill Agent Fleet's agents use, kept here as the source of truth. Copied from gofind-method on 2026-12-18.

| Skill | Used by | Origin | Changed here |
|---|---|---|---|
| `gf-fleet-task` | Whoever creates tasks (a Claude session with the `agent-fleet` MCP tools) | gofind-method `src/gf-skills/4-implementation` | Yes: task types, required acceptance commands, result on today's code |
| `gf-write-requirement` | Supervisor | gofind-method `src/core-skills` | Yes: three kinds of check, "Today" column, real path |
| `gf-planning` | Planner | gofind-method `src/gf-skills/4-implementation` | No |
| `gf-review-adversarial-general` | Planner | gofind-method `src/core-skills` | No |
| `gf-review-diff` | Reviewer, Deep reviewer | gofind-method `src/core-skills` | No |
| `gf-review-edge-case-hunter` | Deep reviewer | gofind-method `src/core-skills` | No |
| `gf-review-verification-gap` | Deep reviewer | gofind-method `src/core-skills` | No |
| `gf-frontend-patterns` | MVP dev | gofind-method `src/gf-skills/4-implementation` | No |
| `gf-build-base-component` | MVP dev | gofind-method `src/core-skills` | No |
| `gf-editorial-review-prose` | Method dev | gofind-method `src/core-skills` | No |
| `gf-brd-from-code` | BRD writer | gofind-method `src/core-skills` | No |
| `gf-brd-format` | BRD writer | gofind-method `src/core-skills` | No |
| `gf-start-coding` | Every agent in the GoFind workspace (shared skill) | gofind-method `src/core-skills` | No |
| `gf-create-pr` | Not loaded by the daemon (see below) | gofind-method `src/core-skills` | No |
| `gf-start-code-commit` | Not loaded by the daemon (see below) | gofind-method `src/core-skills` | No |

Some skills mention other gofind-method skills as optional next steps (`gf-review-plan`, `gf-create-pr`, `gf-figma-audit-base-components`, ...). Agent Fleet's workflows do not call them, so they are not copied.

## Pull requests: what is a skill and what is code

- **Opening a PR** is done by the daemon, not by a skill: `packages/daemon/src/task-landing.ts` runs `gh pr create` with a title and body it builds itself. `gf-create-pr` and `gf-start-code-commit` (branch names, Conventional Commits, PR body, CI rules per repository) are copied here so the rules live next to the code, but the daemon does not read them. To make landing follow them, port their rules into `task-landing.ts` or have the landing step load them.
- **Reviewing a PR** (the PR Reviewer Worker) runs the `reviewer` agent with `gf-review-diff`, but most of its rules are a prompt in `packages/daemon/src/pr-reviewer.ts`, including what counts as blocking ("Block only on real defects … Style and taste are never blocking"). A change to how PRs are judged goes there, not only into the skill.

## Rules the task-writing skills enforce

- Every task names a type; the type sets the required "Done when" lines and the kind of proof.
- Every task has completion criteria, and every criterion has proof: a screenshot, a request and response, a script's output or a command. A verifier agent with no context of the developer's run reproduces each criterion; an acceptance command for it to run is required only when the result comes from a model or a real service.
- Each proof of new behaviour fails on today's code for the right reason; each must-not-break proof passes on today's code.
- No goal asks for a state the developer cannot reach from its worktree (another branch, production, a service that is not running), and no goal is checked by reading a diff.

## Installing

The daemon reads skills from `AGENT_FLEET_SKILLS_DIR`, or `~/.claude/skills` when it is not set. Point that variable at this folder: every skill the agents use is here.

gofind-method still has its own copies, used by other GoFind skills (`gf-issue-to-pr`, `gf-write-issues`, ...). Change a skill here first, then update gofind-method from it.
