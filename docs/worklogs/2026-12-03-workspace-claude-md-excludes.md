# Workspace option to skip CLAUDE.md files for agents

**Status:** DONE

## Goal

A workspace can tell Agent Fleet not to load some CLAUDE.md files into its agents, usually the person's own `~/.claude/CLAUDE.md`. This saves roughly 4.5k–10k input tokens per run. Skills keep loading, and so does the repository's own CLAUDE.md.

Not in scope:
- turning the option on for GoFind (that is a `team.json` change in gofind-method);
- moving rules into the workspace `AGENTS.md`.

## Evidence that shaped the design

- `--setting-sources project,local` still loaded `~/.claude/CLAUDE.md`, but dropped every user skill (106 → 15), including gf-start-coding. Rejected.
- `--bare` skips CLAUDE.md but never reads OAuth. Rejected.
- `--settings '{"claudeMdExcludes":["C:/Users/DRT-PD3/.claude/CLAUDE.md"]}'` skipped only that file. gf-start-coding stayed listed and the Skill tool opened it. Input tokens on one Haiku run went from 45,494 to 34,870. The same path written with backslashes excluded nothing.
- Behaviour test with Opus on a task that tempts an edit under `deploy/`:
  - with the global CLAUDE.md: no edit;
  - without it: `deploy/docker-compose.yml` was edited (2 of 2 runs);
  - without it, but with one explicit "never modify deploy/" line in the workspace context: no edit.

  So a workspace that turns this on must carry its hard rules in its `AGENTS.md`.

## Success criteria

- C1 A workspace in `team.json` accepts an optional `claudeMdExcludes` list. A file without the field parses and is written back as before.
- C2 Runs in a workspace that has the field get it in `--settings`, with `~` expanded to the home directory and backslashes turned into `/`. Runs in other workspaces keep the same settings.
- C3 With the settings the daemon builds, a real `claude -p` run no longer sees `~/.claude/CLAUDE.md` and still lists gf-start-coding.
- C4 Gates: typecheck, lint and tests pass.

## Result

C1 (`node scripts/e2e/team-file-check.mjs`): hand edit, save from the app, and restart:
```
2   workspace context now from: …\workspaces\demo\AGENTS.md -> "# Demo context kept in git" · shared skills=gf-start-coding · claudeMdExcludes=["~/.claude/CLAUDE.md"]
4 saved in the app -> file says web-dev model=sonnet commands=["pnpm test"] · workspace claudeMdExcludes=["~/.claude/CLAUDE.md"]
5 after restart: path=true loaded=true agents=planner:opus developer:default reviewer:default web-dev:sonnet claudeMdExcludes=["~/.claude/CLAUDE.md"]
```

C2 (`buildClaudeArgs` called from a scratch script):
```
without excludes has key: false
C:\Users\DRT-PD3\.claude\CLAUDE.md  ->  C:/Users/DRT-PD3/.claude/CLAUDE.md
~\.claude\CLAUDE.md  ->  C:/Users/DRT-PD3/.claude/CLAUDE.md
~/.claude/CLAUDE.md  ->  C:/Users/DRT-PD3/.claude/CLAUDE.md
**/notes/CLAUDE.md  ->  **/notes/CLAUDE.md
```

C3: `claude -p --model haiku --settings <settings built for ["~/.claude/CLAUDE.md"]>` in an empty git repository. The three answer lines are: first sentence under "Working standards"; gf-start skills; skill count.
```
NONE
gf-start-code-commit, gf-start-coding
105
```
The same question without the settings quoted "These apply to every project on this machine."

C4: typecheck exit 0 · lint exit 0 · `Test Files 14 passed (14)`, `Tests 138 passed (138)`.

## Follow-ups

- Turn it on for GoFind (`"claudeMdExcludes": ["~/.claude/CLAUDE.md"]` on the workspace in gofind-method `agent-fleet/team.json`). Do this only after gofind-method PR #23 (the deploy/.github rule in `AGENTS.md`) is merged, and the local checkout the daemon reads is on it.
- Agent Fleet code still hard-codes `deploy/` and `.github/` rules in `pr-reviewer.ts` and `fix-task-writer.ts`. These are GoFind rules and belong in workspace configuration.
- The Team tab does not show or edit the field yet. It is set by editing `team.json`.
