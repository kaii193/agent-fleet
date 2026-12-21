---
name: af-planning
description: Turns a short TEXT description of a feature or task into a lightweight, code-ready overview — a dependency-ordered task list with real file paths, grounded in the codebase with a quick glob/grep pass. No GitHub issue and no other skill required to produce it — fully self-contained by default. Unlike the old fast path, its output is written in the same shape `gf-review-plan` expects (Given/When/Then acceptance criteria, a Proposed Components/Functions list, `overview-issue-local-<slug>.md` under the shared implementation-artifacts folder), so the full `gf-review-plan` → `gf-finalize-plan` → `gf-dev-from-plan` gate is an optional, ordinary hand-off away whenever the work turns out to need it — still with no GitHub issue involved anywhere in the chain. Use when the user says "plan this", "lập plan nhanh", "quick plan for <feature>", "phác thảo kế hoạch", "lên kế hoạch làm <X>", or wants a simple plan without fetching a GitHub issue.
---

# Go Find Planning (Lightweight)

**Goal:** Take a short text description of what to build and produce one **overview file** you can start coding from directly — a dependency-ordered task breakdown with real file paths, Given/When/Then acceptance criteria, and short notes. It grounds lightly in the real codebase and does NOT run any review, reuse, or contract gate itself. It is the fast path — but the file it writes is structurally the same thing `gf-plan-from-issue` produces, so it is NOT a dead end: point `gf-review-plan` at it whenever you decide you want the full gate after all.

**When to use vs. not:**
- **Use this** for quick project work: a small feature, a fix, a spike, or any task where you just want a sensible plan and to start building, with no GitHub issue to fetch.
- **Skip straight to coding from its output** when the work is genuinely low-stakes and you trust it as-is.
- **Run `gf-review-plan` on its output** (then optionally `gf-finalize-plan` → `gf-dev-from-plan`) when the work turns out to be higher-stakes than expected and you want the strict guarantees (reuse analysis, contract/change-request gate, verified `ready-for-dev` status) — without ever going back to fetch a GitHub issue. See Step 6.

**Self-contained by default:** this skill itself invokes no other skill to produce its output. It reads project config for language/folder (falling back cleanly if absent) and never blocks on it. `af-start-coding` is an optional companion to consult *while implementing*. `gf-review-plan` is an optional companion to consult *after*, when you want the gate — see Step 6.

## Inputs

- **Requirement (required)** — a plain-text description of the feature/task/change. That is the only required input; there is no GitHub issue number to provide.
- **`{revision_note}` (optional)** — what is wrong with a previously written overview and how to fix it. When present, revise the existing overview file instead of writing a fresh one. Re-running with the same request and no revision note reproduces the same overview — to change the output, change the input.

## Execution

### Step 1: Resolve output basics (light, never block)

- If `{project-root}/_gf/gf/config.yaml` exists, read `{communication_language}`, `{document_output_language}`, and `{implementation_artifacts}` from it. Otherwise use neutral defaults: reply in the user's language, write the overview in the same language, `{implementation_artifacts}` = `{project-root}/_gf-output/implementation-artifacts`.
- Bind the output path template `{output_file}` = `{implementation_artifacts}/overview-issue-local-{{slug}}.md`. This is the **same folder and naming shape** `gf-plan-from-issue` writes to — `local` stands in for the issue number no GitHub issue provides — so `gf-review-plan` can discover and review this file exactly as it would a real overview, with zero changes on its side.

### Step 2: Understand the request

- Read the requirement. If it is already clear enough to plan, proceed — do NOT force a clarification round.
- Only if something essential is genuinely ambiguous (unclear scope or target), ask **at most one or two** questions, one at a time. Keep it light; this is the fast path.

### Step 3: Ground lightly in the codebase

- Derive the key nouns/domains from the request and run a quick `glob`/`grep` pass to find the relevant files, directories, and existing patterns to build on.
- Confirm that any file path the plan will name actually exists (for files to modify) or that its parent directory exists (for files to create).
- Do NOT fabricate paths. If you cannot find where something lives, say so in the plan as an open note rather than guessing. This is a quick pass, not a full architecture review.
- Business rules, still light: if a gofind-brd clone sits next to the repo (`../gofind-brd`), read only `<project>/INDEX.md`, open at most the 2 BRDs whose title or `code_refs` match the files found above, and list in **BRD impact** any `FR`/`BR` the plan changes. No clone → write `BRD impact: not checked (no gofind-brd clone)` and move on; never block on it.

### Step 4: Draft the overview

- **Revision run:** if a `{revision_note}` was given, read the prior `overview-issue-local-*.md` first and apply every correction, keeping what was already right. Otherwise draft fresh.
- Enumerate a short **Proposed Components / Functions** list: every component/function/module the work introduces or touches, with its name, kind, and file area. Keep it lean — this is what `gf-review-plan`'s reuse analysis would walk if you run it later, not a research exercise.
- Write a **task breakdown**: a numbered list of tasks ordered by dependency. Each task names a **real file path + a specific action** (create / modify + what).
- Write a short **Acceptance criteria** section in **Given/When/Then** form — one AC per task or per distinct behavior, as lean as the task genuinely allows. This is the one place not to cut corners: a missing or non-G/W/T acceptance-criteria section is exactly what would immediately block `gf-review-plan` later, so write it properly now even though the rest of this skill stays light.
- List any **Assumptions** and **Open Questions** briefly at the end instead of stalling on them.

### Step 5: Write the overview file

- Expand `{output_file}`: substitute `{{slug}}` with a short kebab-case slug from the requirement, and resolve `{implementation_artifacts}` to a concrete **absolute path** with no `{...}`/`{{...}}` left. Create the parent directory if it does not exist.
- Write the overview to that path with the structure in **Overview file structure** below. This is a real write.
- Verify the file exists and is non-empty. Do NOT report success until it does.

### Step 6: Report

- Report the overview is ready, quoting the verified absolute path.
- Surface the Assumptions / Open Questions in your message so the user can adjust.
- Tell them they can start coding directly from it (optionally consulting `af-start-coding` while implementing), or re-run this skill with a `{revision_note}` to change it.
- **Mention the optional gate, explicitly:** if this turns out to be higher-stakes than expected, running `gf-review-plan` on this exact file gets the full reuse analysis (Semble/GitNexus) + contract gate + rubric review, with no GitHub issue needed anywhere — READY there can then flow into `gf-finalize-plan` (self-certifies `ready-for-dev`) and `gf-dev-from-plan`, discovered by the same `local-<slug>` naming, no extra wiring required. This is optional, not a recommendation to always do it — most quick plans never need it.

## Overview file structure

```
# Overview: <short title>
status: overview · <date>
issue: local
url: (none — no GitHub issue)

## Requirement summary
<the request, plus any clarifications>

## Acceptance criteria
1. Given <context>, When <action>, Then <observable outcome>
2. ...

## Proposed Components / Functions
- <name> (<kind: module/function/component/...>) — <file area>
- ...

## Task breakdown
1. <file path> — <specific action>
2. ...

## Grounding notes
<relevant existing files/patterns found via glob/grep, with paths>

## BRD impact
<BRD rule | current rule | keeps / changes | task — or "None", or "not checked (no gofind-brd clone)">

## Assumptions
## Open Questions
```

## Keep it light — do NOT

- Do NOT run reuse analysis, contract gates, change requests, or a review/finalize loop **yourself** — that is `gf-review-plan`'s/`gf-finalize-plan`'s job, invoked separately and only when the user wants it (Step 6). Running this skill never triggers them automatically.
- Do NOT pause for approval before writing the file; the user reviews the written overview and asks for changes after.
- Do NOT invoke other skills or fetch a GitHub issue to produce this file — direct text in, overview out, always. (The optional gate in Step 6 is the one exception, and it is the *user's* call to invoke it, not this skill's.)

## Halt conditions

- HALT if no requirement text is provided and the user does not supply one.
- HALT if, after writing, the overview file does not exist or is empty at the resolved path — report the failure; never claim success when the file was not written.
