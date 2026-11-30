# Phase 2 — agent team across linked repositories

Status: proposed (revised for multi-repo, direction B) · 2026-11-30

## Requirement
Open GitHub issues carrying a chosen label become tasks for a **project group** — a set of linked repositories such as frontend, backend and AI service. The planner reads every repository in the group and splits the work per repository. After a human approves the plan, one developer agent per involved repository works in that repository's task worktree, in dependency order (backend before the frontend that consumes it), reading — but never writing — the worktrees it depends on. A reviewer checks every diff and the consistency between them. The result is one local branch per involved repository plus a review report. Nothing is pushed, merged or written to GitHub.

Not in phase 2: pushing, PRs, writing to GitHub, the full `gf-review-plan`/`gf-finalize-plan` gate, Docker sandbox, agents other than Claude Code.

## Verified facts this design relies on
All probes ran 2026-11-30 against Claude Code 2.1.332 on native Windows with `--permission-mode dontAsk`, model sonnet.

| Fact | Evidence |
|---|---|
| `--worktree <name>` reuses an existing worktree, including one the daemon created with `git worktree add -b worktree-<name> .claude/worktrees/<name>` | second run read a marker the first wrote; BE agent's `cwd` was the daemon-made worktree |
| A directory passed with `--add-dir` is readable; a directory not passed stays blocked by `blockReadsOutsideWorkingDirectories` | FE agent read BE `openapi.yaml`; read of `other/secret.txt` denied, canary absent from output |
| A directory passed with `--add-dir` is **writable** by default, even in a `--worktree` session | BE agent wrote `FROM-BE.md` into the FE worktree |
| `Write(<path>)` rules do **not** restrict the Write tool — in settings or on the CLI, absolute or relative | 8 variants, all written |
| `Edit(<path>)` rules **do** restrict the Write tool. Relative forms work on the CLI; absolute paths work as `C:/…/**`, `//c/…/**` or `C:\…\**`, but **not** as `//C:/…/**` (the documented form) or `**/…/**` | 6 absolute variants: 3 blocked, 3 written |
| `--disallowedTools` is more reliable than `settings.permissions.deny` (`Edit(/e3-root/**)` was ignored via settings, honoured via CLI) | relative-rule probe |
| A deny-rule refusal arrives as a tool error ("File is in a directory that is denied by your permission settings"), not a `permission_denied` event | same probe |
| With `Bash(npm test *)` allowed, read-only commands on paths outside the working directories are refused | scoped-Bash probe |
| `gf-planning` may ask questions; writes `_gf-output/implementation-artifacts/overview-issue-local-<slug>.md` | its SKILL.md |
| `gf-dev-from-plan` halts on a non-`ready-for-dev` plan unless the user explicitly confirms | its SKILL.md step 3 |
| `gf-code-review` halts for human input; `gf-review-edge-case-hunter`, `gf-review-verification-gap`, `gf-review-adversarial-general` do not | their SKILL.md files |

Not yet verified (covered by criteria below): whether a Bash redirect (`echo x > <read-only dir>/f`) bypasses an `Edit` deny; whether the `Edit` deny also blocks the Edit and NotebookEdit tools.

## Decision: no write isolation between repositories in a group (2026-11-30)
The user decided agents may write into any repository of their group: "if I have the permission, it would be allowed anyway". Consequence accepted: a confused or prompt-injected agent can edit the wrong repository; mitigation is that every repository keeps its own task branch, so the human review per branch still catches it. The read-only `Edit` deny machinery verified above is therefore **not** used in phase 2; the facts stay recorded in case this is revisited.

## The GoFind group (discovered 2026-11-30, read-only inspection)
| Repository | Path | Remote | What it is |
|---|---|---|---|
| mvp | `C:\GoFind\Projects\mvp` | Go-Find-VN/mvp | Nx monorepo: `apps/go-find-api` (backend), `apps/go-find-web` (frontend), shared `libs/*-contract` |
| gofind-assistant | `C:\GoFind\Projects\gf-assistant-server` | Go-Find-VN/gofind-assistant | FastAPI multi-agent RAG chatbot |
| gofind-method | `C:\GoFind\Projects\gofind-method` | Go-Find-VN/gofind-method | The GoFind Method skills/workflow framework |

Links found in code:
- **mvp → assistant:** `go-find-api` calls the assistant (`ASSISTANT_INTERNAL_URL`, `ASSISTANT_SERVICE_TOKEN`), forwards Kafka notifications to it (`notification/assistant-process-forwarder.ts`), and accepts delegations from it (`chat/chat-delegation.controller.ts`, guarded by `ASSISTANT_DELEGATION_KEY`). `go-find-web` embeds the assistant in "AI mode" (`features/ai-mode/*`, `CSP_ASSISTANT_ORIGIN`).
- **assistant → mvp:** HTTP clients to the core API (`app/shared/clients/gofind.py`, `domain.py`, `agent_api.py`; `GOFIND_API_BASE_URL`) and validation of mvp-issued JWTs (`app/shared/identity/external_jwt.py`).
- **Contract:** `mvp/docs/architecture/openapi.yaml` ("Go Find (DRT) Core API") is the source; `gf-assistant-server/data/domain/openapi.yaml` is "Go Find Core API, assistant subset" — 293 of its 304 paths exist in mvp's spec, so 11 have drifted. `mvp/docs/architecture/ERD.md` holds the data model.
- **Method:** not a runtime dependency. It is installed into both mvp and the assistant as `_gf/`; a change in gofind-method changes the skills/workflows the other two use.
- `.claude/worktrees/` is git-ignored in all three (mvp only via its local `.git/info/exclude`).

Because mvp and the assistant call each other, the dependency graph has a cycle. A static `dependsOn` cannot order every task, so **the planner decides the order per task** and writes it into `repos-task-<id>.json`; the static hints below only seed the planner's prompt.

## Workspace and shared context (revised 2026-11-30)
The group is a **Workspace**: several repositories plus one shared context document that explains how they relate. Every run in the workspace — plan, dev, review, and ad-hoc runs — receives that document via `--append-system-prompt-file`.

Verified 2026-11-30 (Claude Code 2.1.332, worktree session): a codeword in the file passed with `--append-system-prompt-file` was known to the agent; a codeword in a `CLAUDE.md` placed in the **parent folder** of the repository was **not** loaded. The daemon therefore injects the context explicitly; a parent-folder `CLAUDE.md` is not a substitute.

**The shared context lives at the workspace level, as `AGENTS.md` in the workspace folder** — the folder that holds the repositories — not inside any single repository. For GoFind that is `C:\GoFind\Projects\AGENTS.md` (created 2026-11-30 from the inspection above). Using the `AGENTS.md` name keeps it readable by people and by other agent tools; agent-fleet does not rely on any tool discovering it on its own.

- `Workspace { id, name, rootPath, repos: WorkspaceRepo[], issueSource: { repo, label } | null }`; the context file is always `<rootPath>/AGENTS.md`.
- The app shows and edits that file; the daemon checks it exists and is non-empty before starting any run in the workspace (W3).
- Verified with the real file: asked which file is the source of truth for the core API, an agent without the flag answered "UNKNOWN"; with `--append-system-prompt-file C:\GoFind\Projects\AGENTS.md` it answered `mvp/docs/architecture/openapi.yaml` and named the assistant's subset copy.

**Finding to investigate separately:** in these headless runs no `CLAUDE.md` was loaded at all — not the repository's own, with or without `--worktree`, with or without `--add-dir` and `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`; the `init` event listed only the `auto` memory path. AGENTS.md is not loaded natively either. Consequence for phase 1 as well: agents working in mvp currently do not see `mvp/CLAUDE.md`. Until the cause is known, the daemon should also inject the repository's own `CLAUDE.md` when present.

## Model
```
Workspace "GoFind"
 ├─ issue source: (open decision) label "agent-ready"
 ├─ repo mvp                role "core"       hint: owns openapi.yaml + ERD.md
 ├─ repo gofind-assistant   role "assistant"  hint: consumes the core API subset; must follow openapi changes
 └─ repo gofind-method      role "method"     hint: tooling; changes affect _gf/ in the other two
```
- `Workspace { id, name, repos: WorkspaceRepo[], contextPath, issueSource: { repo, label } | null }`
- `WorkspaceRepo { projectId, role, hint, devCommands: string[] }` — a single repository is a workspace of one.
- Execution order comes from the approved plan (`order: role[][]` — each inner list runs in parallel), not from the workspace.
- `Task { id, workspaceId, source, title, body, stage, homeRole, involvedRoles[], planPath, reviewPath, baseCommits: Record<role, sha>, runIds: { plan[], dev: Record<role, runId[]>, review[] }, failureReason, createdAt, updatedAt }`
- `stage`: `planning | awaiting-approval | developing | reviewing | ready-for-human-review | rejected | failed`
- `Run` gains `taskId`, `role` (`plan | dev | review | adhoc`) and `repoRole`.

## Flow
```
issue (read-only gh poll) ─► Task
 [plan]    cwd: home repo, --worktree task-<id>
           read-only: main checkouts of every other repo in the group
           output: plan + repos-task-<id>.json  { involved: ["backend","frontend"], perRepo: {...} }
 awaiting-approval ── Reject ─► rejected   └─ Request changes ─► [plan] with revision_note
 [dev ×N]  one run per involved repo, topological order by dependsOn; independent repos in parallel
           cwd: that repo, --worktree task-<id>
           read-only: home task worktree (the plan) + task worktrees of its dependencies
 [review]  cwd: home task worktree; read-only: every involved task worktree + daemon-written diffs
           writable: only the task's review folder under the daemon data dir
 ready-for-human-review: branch worktree-task-<id> in each involved repo + plan + diffs + review
```

## Role run builder
Every role keeps phase 1 enforcement (`dontAsk`, block outside working dirs, unlisted shell tools denied, `--strict-mcp-config`, turn/budget caps) and adds `--add-dir` for each directory the role may use. Added directories are writable (see the decision above); the boundary is the group, not the repository.

| Role | Tools | Added directories |
|---|---|---|
| plan | Read, Glob, Grep, Write, Skill | main checkouts of the other group repos (the planner is told to write only its plan files) |
| dev | Read, Glob, Grep, Edit, Write, Skill, `Bash(<repo devCommands>)` | home task worktree (plan) + task worktrees of the repos ordered before it |
| review | Read, Glob, Grep, Write, Skill | every involved task worktree + the daemon's diff folder; report goes to the task review folder |

Main checkouts are never the target of a dev run: dev agents work only in task worktrees, so the repositories you have checked out stay untouched.

Issue text is untrusted: the planner cannot execute anything, and nothing executes until a human approves the plan.

## Success criteria (to be fixed once approved)
Single-repo behaviour
- P1: Every open issue with the group's label becomes exactly one task within one poll; re-polling creates no duplicates; unlabelled or closed issues are ignored; only read-only `gh` commands are run.
- P2: The planner asks no questions; the task reaches `awaiting-approval` and the app shows the plan. No plan file → task `failed` with that reason.
- P3: No dev run starts before Approve. Reject → `rejected`. Request changes → planner re-runs with the note; the revised plan is shown.
- P4: Dev uses the task worktree and the approved plan; an allowlisted command runs; a non-allowlisted command is refused and logged.
- P5: The reviewer runs only after every dev run succeeded; an attempt to modify a source file is refused and logged; the report is shown.
- P6: A finished task is `ready-for-human-review`; no push, merge, PR or GitHub write at any point.
- P7: A failing run marks the task `failed` with the reason; later stages do not start; Retry re-runs only the failed run.
- P8: Task runs count against the global concurrency limit.
- P9: A daemon restart mid-stage marks the task `failed` ("interrupted"); Retry resumes from that run.

Multi-repo behaviour
- M1: In the GoFind group the planner can read all three repositories and the plan names the involved repositories and their order (`order: role[][]`), validated by the daemon; an invalid or empty order fails the task.
- M2: Dev runs follow the approved order: a repository runs only after every repository in earlier steps succeeded; repositories in the same step run concurrently.
- M3 (revised by user decision): a later dev agent can read the task worktree of an earlier one, including a contract that agent changed in this task. Writes across repositories in the group are **allowed**; no main checkout is modified by any run (checked with `git status` on each main checkout before and after).
- M4: The review covers every involved diff and checks cross-repo consistency (e.g. the assistant's API subset vs mvp's openapi); the finished task lists one branch per involved repository; deleting the task removes its worktree in every repository (with the phase 1 confirmations).

Workspace and shared context
- W1: In the app you can create a workspace, add registered projects to it with a role and a hint, and view and edit its context document.
- W2: Every run started in a workspace — plan, dev, review, ad-hoc — receives the context document; an e2e probe asks the agent for a codeword that exists only in the context file and gets it back.
- W3: If the context file is missing or empty, no run starts and the app shows which file is missing.

- P10: Gates green; e2e covers P1–P9 and M1–M4 with a fake `gh` serving fixture issues and real agents; one read-only `gh` listing against a real repository you choose.

## PR plan
1. `feat(daemon)`: project groups, task model, stage machine with dependency ordering — unit tests (P2, P3, P7–P9, M2).
2. `feat(daemon)`: role run builder (`--add-dir`, read-only `Edit` denies, role tool sets) — unit tests + real-agent probe (P4, P5, M1, M3).
3. `feat(daemon)`: GitHub issue source via read-only `gh` polling (P1).
4. `feat(app)`: groups, task board, plan approval, per-repo progress, review view (P2–P6, M4).
5. `test(e2e)`: phase 2 suite (P10).

## Open decisions
1. Approve the daemon calling `gh` (network read from GitHub) on a timer.
2. Where GoFind issues live: per repository (mvp, gofind-assistant, gofind-method each labelled), or one central repository.
3. Real repository for the read-only `gh` check in P10.
4. Subscription vs API key for unattended runs.
5. Dev command allowlist per repository — mvp uses Nx/Jest/Biome, the assistant is Python (pytest?), gofind-method uses bun/npm; proposed defaults to be read from each repo's own test scripts and confirmed by you.
6. Poll interval (5 minutes proposed).
7. Whether `gofind-brd` (BRD documents both mvp and the assistant reference) joins the group.
