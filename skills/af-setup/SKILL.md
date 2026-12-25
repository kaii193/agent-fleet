---
name: af-setup
description: 'Set up Agent Fleet for a product: install the af- skills, register the workspace and every repository it is made of, learn how each repository and the whole product really run (install, start, ports, shared services, env wiring, test accounts, checks), write that into the workspace context the agents read, fill team.json, and prove it with a preflight and a smoke task. Use when the user says "setup agent fleet", "cài agent fleet", "onboard repo mới vào fleet", "thêm workspace", "agent không chạy được app", "chuẩn bị môi trường cho agent", or when tasks keep failing for environment reasons (a service not running, a command that cannot run, no test account), even if they never say "setup".'
---

# Set up Agent Fleet for a product

Agent Fleet's agents can only prove work they can run. A task fails "not met" when the developer or the verifier cannot start the app, reach a database, sign in, or run a check, however good the code is. Setup is therefore not "install the app": it is teaching the fleet **how this product runs**, across every repository it is made of, and checking that an agent in a fresh worktree really can.

A product is a **workspace**: several repositories (a backend, a web app, an assistant service, a docs or method repo) that ship together. Setup covers the workspace as a whole, then each repository.

Work with the user. Discover everything you can from the repositories; ask only for what you cannot find (secrets, which accounts to use, which ports are free). Never read the values in a `.env` file: read `.env.example`, or only the variable names.

## What you produce

| File | Where | Read by |
|---|---|---|
| `team.json` | the team folder (see step 2) | the daemon: agents, workflows, workspaces, repositories |
| `workspaces/<name>/AGENTS.md` | the team folder | every agent, at the start of every run |
| `~/.claude/skills/af-*` | the user's machine | every agent and every Claude session that writes tasks |

The daemon gives agents only the workspace `AGENTS.md`. So **how the product runs goes into that file**, in its own section, not into a separate document nobody is told to read.

That section is also what decides acceptance criteria. `af-fleet-task` gets it from `get_task_writing_guide` and gives every criterion a proof the agents can produce; the supervisor, following `af-write-requirement`, sends back a task whose criterion needs something the section does not list. A wrong or missing entry here turns into tasks that cannot be proven.

## 1. Install

1. Prerequisites on the machine: Node 24 or later, pnpm, git, the GitHub CLI signed in (`gh auth status`), Claude Code signed in (`claude --version`). Ask the user to fix anything missing.
2. The agent-fleet repository cloned, on `master`, up to date.
3. Skills and MCP: the installed app puts the default skills in `~/.claude/skills/` by itself (agents are Claude Code processes and load skills from there). From the agent-fleet repository run `node scripts/install.mjs` once: it adds the optional skills, keeps every skill the user has edited, registers the `agent-fleet` MCP server for Claude Code and every Claude Desktop config it finds, and lists anything missing. Run it again whenever the skills change.
4. Run the fleet from source so it always has the latest code: `scripts\start-fleet.cmd`. To start it at login, run `scripts\register-autostart.ps1` once. The fleet works only while the daemon runs: a sleeping or closed machine stops every task.

## 2. Register the workspace and its repositories

1. Choose the team folder: a folder under version control that holds `team.json` and `workspaces/`, so changes to the team go through pull requests. In the app, **Agents → Store in a file** (the button reads **Change** once a file is set) points the daemon at it.
2. List the repositories that make up the product, with the user. For each: its local path (the main checkout), its GitHub name, and its **role** in one word (core, web, assistant, method, docs).
3. Register each repository and add them to one workspace (in the app, or check with the MCP tools `list_repositories` and `list_agents`).
4. Decide which repositories agents may change. A repository people update by hand (business documents, for example) stays out of tasks; say so in `AGENTS.md`.

## 3. Learn how each repository runs

For every repository, read these sources, in this order, and stop when you can answer every question below: `README*`, `CLAUDE.md` or `AGENTS.md`, `package.json` and workspace files (`nx.json`, `project.json`, `pnpm-workspace.yaml`), `pyproject.toml` or `requirements*.txt`, `Makefile`, `docker-compose*.yml`, `.env.example`, `.github/workflows/*.yml`, `scripts/`.

| Question | Why the fleet needs it |
|---|---|
| How is it installed in a fresh checkout? | becomes `setup` (runs in every new worktree) or `link` (folders to share, such as `node_modules` or `.venv`) |
| How is each service started, on which port, set by which variable? | the developer and the verifier start it themselves on a free port |
| How do you know it is up (health URL or log line)? | proof is taken only once the service is ready |
| Which shared services does it need (database, cache, queue, model gateway), and how are they started? | a missing service is the most common reason proof cannot be produced |
| Which variables point at the other repositories' services? | lets two worktrees of two repositories talk to each other |
| Which commands check it: fast tests for one file, lint, typecheck? | become `gates` and the developer's quick checks |
| Which test accounts exist, by role, and in which `.env` variables? | become `testAccounts`; proof of anything behind a sign-in needs them |
| Which rules does CI apply to a pull request (title, branch, issue link, protected files)? | become `pullRequestRules`, checked before a branch is pushed |
| What can an agent never reach (production, a real phone, payments, `deploy/`)? | goes under "Manual checks" in tasks, never into a goal |

Write down what you could not find and ask the user. Do not guess a port, a command or an account.

## 4. Write the workspace context

`workspaces/<name>/AGENTS.md` has two halves. Keep each short and concrete: agents read it on every run.

**How the code fits together** (most teams already have this): the repositories table (role, GitHub name, local path, what it is), how they call each other, which repository owns which contract, the order of changes across repositories, and hard rules (never touch `deploy/` or `.github/`).

**How the product runs** (the half that is usually missing):

```markdown
## How the product runs

### Shared services
| Service | Start with | Port | Ready when |
|---|---|---|---|
| Postgres (pgvector) | `docker compose -f <file> up -d db` | 5439 | `pg_isready -h localhost -p 5439` |

### Services
| Service | Repository | Install | Start | Port variable (default) | Ready when |
|---|---|---|---|---|---|
| core API | shop-api | `pnpm install` | `pnpm start` | `PORT` (3000) | `GET /health` returns 200 |

### Wiring between services
- core API → assistant: `ASSISTANT_INTERNAL_URL=http://localhost:<assistant port>`
- When a task changes two repositories, start both worktrees on free ports and point these variables at each other. A repository the task does not change uses its running main checkout.

### Test accounts
| Role | Repository | Login variable | Password variable | State |
|---|---|---|---|---|

### Smoke flow
1. Sign in as <role>, open <screen>, do <action>, see <result>.

### Out of reach for agents
- Production and staging servers, real phones, payments, `deploy/`, `.github/`.
```

## 5. Fill team.json

For each repository under `repositories`:

| Field | Set it to |
|---|---|
| `link` | git-ignored folders to share from the main checkout (`node_modules`, `.venv`). `.env` is copied into every worktree automatically; list it only to make it required. |
| `setup` | commands that make a fresh worktree runnable, when a link is not enough |
| `gates` | lint, typecheck and the test suite: the daemon runs them after the developer, as "nothing else broke" |
| `landing`, `targetBranch`, `allowedTargetBranches`, `mergeMethod` | how work reaches the repository (`pr` for pull requests) |
| `testAccounts` | `{ "who", "login", "password" }` with `.env` variable names, never values |
| `pullRequestRules` | `title`, `branch`, `body` (patterns, `/…/i` for flags), `protectedPaths`, `changeRequestFile`, copied from the repository's CI |
| `antiStuck` | `readyChecks` from the "Ready when" column of step 4 (`command`, `start`, `waitSeconds`), so a dead service stops a task before a developer runs; `installCommand` (for example `pnpm install`) for tasks that change dependencies; `budget` and `escalationModel` when the defaults (8 rounds, 6 hours, no other model) do not fit; `handoverGate: false` only for a repository the person wants to land locally (its tasks then wait for a person when they run out of budget; with the gate on they would not be accepted at all); `protectedPaths` for scripts that only measure (an eval or acceptance script nobody should change to make a task pass), never product code or tests; `watchdog.noProgressMinutes` above 30 when a single step in this repository (a long build or eval run in the foreground) can take longer. See `docs/design/phase-3-finish-or-stop.md` |

Agents: one `dev` agent per repository with `allowedCommands: ["*"]` and the repository's own skills; a supervisor with `af-write-requirement`; a planner with `af-planning`; a reviewer with `af-review-diff`. Give the reviewer (and the deep reviewer) a different `model` from the developers when more than one is available: a reviewer on the same model tends to share the developer's blind spots. Workspace: `sharedSkills: ["af-start-coding"]` and `context` pointing at the `AGENTS.md` from step 4.

Skill names in `team.json` must be installed `af-` skills, or the daemon refuses the file and keeps the old team.

## 6. Prove the setup

Setup is done when an agent in a fresh worktree can do what a task will ask of it. Check, in this order, and fix before moving on:

1. **Daemon sees the team.** `list_agents`, `list_workflows` and `list_repositories` return what `team.json` says, with no error at the top of the Agents tab.
2. **Checks run as an agent sees them.** `node scripts\preflight.ts` from the agent-fleet repository creates a worktree per repository from its target branch, exactly as an agent gets it, and runs the developer's check commands. Every repository must pass or say "no tests".
3. **Shared services are up.** Run each "Ready when" command from step 4.
4. **Each service starts from a worktree.** For each repository, start it from a fresh worktree on a free port and hit its "Ready when" check.
5. **The smoke flow works**, including signing in with each test account.
6. **Unfinished drafts cannot be merged.** For each repository that lands by pull request, offer to copy `templates/github/agent-fleet-person-todos.yml` from the agent-fleet repository into its `.github/workflows/`, and tell the person to make the check "Agent Fleet: việc cần người" required in the target branch's protection. Copy it only if they say yes; the branch protection is theirs to set.
7. **One real task per repository.** Create a small Quick task whose criteria need the app running (for example: "the health endpoint returns the version") with `af-fleet-task`. Follow it with `get_task` until it lands, then read the verifier's report: every criterion must have its own evidence.

## 7. Report

End with a table the user can act on:

| Repository | Installs | Starts | Checks pass | Test accounts | Can prove UI | Can prove API | Missing |
|---|---|---|---|---|---|---|---|

"Missing" names exactly what a person must do (start a service, add a variable to `.env`, create an account), and says which kinds of task will fail until it is done.
