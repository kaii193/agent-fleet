# Agent Fleet skills

Every skill here carries the `af-` prefix. Start a new product with `af-setup`.

Every skill Agent Fleet's agents use, kept here as the source of truth. Copied from gofind-method on 2026-12-18 and renamed from `gf-` to `af-` on 2026-12-21.

| Skill | Used by | Origin | Changed here |
|---|---|---|---|
| `af-setup` | Whoever sets up Agent Fleet for a product (a Claude session) | written here | New: install the skills, register the workspace and its repositories, write how the product runs, fill team.json, prove it with preflight and a smoke task; reviewer on a different model from the developers; `antiStuck` settings (ready checks, install command) |
| `af-brainstorm` | Whoever turns a raw request into work for the fleet (a Claude session) | written here | New: problem, two to four approaches, decisions, expected output as examples, readiness check, then hand over to `af-fleet-task` |
| `af-fleet-task` | Whoever creates tasks (a Claude session with the `agent-fleet` MCP tools) | gofind-method `src/gf-skills/4-implementation` | Yes: task types (including feature-cli), required acceptance commands, result on today's code, size limit per task, reading a task's stop report |
| `af-write-requirement` | Supervisor | gofind-method `src/core-skills` | Yes: three kinds of check, "Today" column, real path |
| `af-planning` | Planner | gofind-method `src/gf-skills/4-implementation` | No |
| `af-review-adversarial-general` | Planner | gofind-method `src/core-skills` | No |
| `af-review-diff` | Reviewer, Deep reviewer | gofind-method `src/core-skills` | Yes: a large diff is reviewed in slices |
| `af-review-edge-case-hunter` | Deep reviewer | gofind-method `src/core-skills` | No |
| `af-review-verification-gap` | Deep reviewer | gofind-method `src/core-skills` | No |
| `af-frontend-patterns` | MVP dev | gofind-method `src/gf-skills/4-implementation` | No |
| `af-build-base-component` | MVP dev | gofind-method `src/core-skills` | No |
| `af-editorial-review-prose` | Method dev | gofind-method `src/core-skills` | No |
| `af-brd-from-code` | BRD writer | gofind-method `src/core-skills` | No |
| `af-brd-format` | BRD writer | gofind-method `src/core-skills` | No |
| `af-start-coding` | Every agent in the GoFind workspace (shared skill) | gofind-method `src/core-skills` | No |
| `af-create-pr` | Not loaded by the daemon (see below) | gofind-method `src/core-skills` | No |
| `af-start-code-commit` | Not loaded by the daemon (see below) | gofind-method `src/core-skills` | No |

Some skills mention other gofind-method skills as optional next steps (`gf-review-plan`, `af-create-pr`, `gf-figma-audit-base-components`, ...). Agent Fleet's workflows do not call them, so they are not copied.

## Pull requests: what is a skill and what is code

- **Opening a PR** is done by the daemon, not by a skill: `packages/daemon/src/task-landing.ts` runs `gh pr create` with a title and body it builds itself. `af-create-pr` and `af-start-code-commit` (branch names, Conventional Commits, PR body, CI rules per repository) are copied here so the rules live next to the code, but the daemon does not read them. To make landing follow them, port their rules into `task-landing.ts` or have the landing step load them.
- **Reviewing a PR** (the PR Reviewer Worker) runs the `reviewer` agent with `af-review-diff`, but most of its rules are a prompt in `packages/daemon/src/pr-reviewer.ts`, including what counts as blocking ("Block only on real defects … Style and taste are never blocking"). A change to how PRs are judged goes there, not only into the skill.

## Rules the task-writing skills enforce

- Every task names a type; the type sets the required "Done when" lines and the kind of proof.
- Every task has completion criteria, and every criterion has proof: a screenshot, a request and response, a script's output or a command. A verifier agent with no context of the developer's run reproduces each criterion; an acceptance command for it to run is required only when the result comes from a model or a real service.
- Each proof of new behaviour fails on today's code for the right reason; each must-not-break proof passes on today's code.
- No goal asks for a state the developer cannot reach from its worktree (another branch, production, a service that is not running), and no goal is checked by reading a diff.

## Installing

Copy every `af-*` folder into `~/.claude/skills` (`robocopy skills "$env:USERPROFILE\.claude\skills" /E /XF README.md`). Agents are Claude Code processes and load skills from there; `AGENT_FLEET_SKILLS_DIR` only changes where the daemon checks that they exist. `team.json` must name the `af-` skills.

gofind-method still has its own copies, used by other GoFind skills (`gf-issue-to-pr`, `gf-write-issues`, ...). Change a skill here first, then update gofind-method from it.
