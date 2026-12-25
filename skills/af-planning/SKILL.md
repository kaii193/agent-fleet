---
name: af-planning
description: Turns a short TEXT description of a feature or task into a lightweight, code-ready overview — a dependency-ordered task list with real file paths, Given/When/Then acceptance criteria and a list of proposed components or functions, grounded in the codebase with a quick glob/grep pass. No GitHub issue and no other skill required — fully self-contained. Use when the user says "plan this", "lập plan nhanh", "quick plan for <feature>", "phác thảo kế hoạch", "lên kế hoạch làm <X>", or wants a simple plan without fetching a GitHub issue.
---

# Planning (Lightweight)

**Goal:** Take a short text description of what to build and produce one **overview file** you can start coding from directly — a dependency-ordered task breakdown with real file paths, Given/When/Then acceptance criteria, and short notes. It grounds lightly in the real codebase and does NOT run any review, reuse, or contract gate itself. It is the fast path.

**When to use vs. not:**
- **Use this** for quick project work: a small feature, a fix, a spike, or any task where you just want a sensible plan and to start building, with no GitHub issue to fetch.
- **Skip straight to coding from its output** when the work is genuinely low-stakes and you trust it as-is.
- **Have the overview reviewed first** (for example with `af-review-adversarial-general`) when the work turns out to be higher-stakes than expected: auth, payments, migrations, or a contract other code depends on.

**Self-contained by default:** this skill itself invokes no other skill to produce its output. `af-start-coding` is an optional companion to consult *while implementing*.

## Inputs

- **Requirement (required)** — a plain-text description of the feature/task/change. That is the only required input; there is no GitHub issue number to provide.
- **`{revision_note}` (optional)** — what is wrong with a previously written overview and how to fix it. When present, revise the existing overview file instead of writing a fresh one. Re-running with the same request and no revision note reproduces the same overview — to change the output, change the input.

## Execution

### Step 1: Resolve output basics (light, never block)

- Reply in the user's language and write the overview in the same language. Follow the repository's own place for plans when it has one; otherwise `{plans_folder}` = `{project-root}/docs/plans`.
- Bind the output path template `{output_file}` = `{plans_folder}/overview-{{slug}}.md`.

### Step 2: Understand the request

- Read the requirement. If it is already clear enough to plan, proceed — do NOT force a clarification round.
- Only if something essential is genuinely ambiguous (unclear scope or target), ask **at most one or two** questions, one at a time. Keep it light; this is the fast path.

### Step 3: Ground lightly in the codebase

- Derive the key nouns/domains from the request and run a quick `glob`/`grep` pass to find the relevant files, directories, and existing patterns to build on.
- Confirm that any file path the plan will name actually exists (for files to modify) or that its parent directory exists (for files to create).
- Do NOT fabricate paths. If you cannot find where something lives, say so in the plan as an open note rather than guessing. This is a quick pass, not a full architecture review.
- Business rules, still light: if the repository or its docs keep written business rules or requirements, open at most the two documents that match the files found above, and list in **Business rules** any rule the plan changes. None found → write `Business rules: none found` and move on; never block on it.

### Step 4: Draft the overview

- **Revision run:** if a `{revision_note}` was given, read the prior overview first and apply every correction, keeping what was already right. Otherwise draft fresh.
- Enumerate a short **Proposed Components / Functions** list: every component/function/module the work introduces or touches, with its name, kind, and file area. Keep it lean; it is not a research exercise.
- Write a **task breakdown**: a numbered list of tasks ordered by dependency. Each task names a **real file path + a specific action** (create / modify + what).
- Write a short **Acceptance criteria** section in **Given/When/Then** form — one AC per task or per distinct behavior, as lean as the task genuinely allows. This is the one place not to cut corners: whoever builds and whoever checks the work both start from it.
- List any **Assumptions** and **Open Questions** briefly at the end instead of stalling on them.

### Step 5: Write the overview file

- Expand `{output_file}`: substitute `{{slug}}` with a short kebab-case slug from the requirement, and resolve `{plans_folder}` to a concrete **absolute path** with no `{...}`/`{{...}}` left. Create the parent directory if it does not exist.
- Write the overview to that path with the structure in **Overview file structure** below. This is a real write.
- Verify the file exists and is non-empty. Do NOT report success until it does.

### Step 6: Report

- Report the overview is ready, quoting the verified absolute path.
- Surface the Assumptions / Open Questions in your message so the user can adjust.
- Tell them they can start coding directly from it (optionally consulting `af-start-coding` while implementing), or re-run this skill with a `{revision_note}` to change it.

## Overview file structure

```
# Overview: <short title>
status: overview · <date>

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

## Business rules
<rule | today | keeps / changes | task — or "none found">

## Assumptions
## Open Questions
```

## Keep it light — do NOT

- Do NOT run reuse analysis, contract gates, change requests, or a review loop yourself.
- Do NOT pause for approval before writing the file; the user reviews the written overview and asks for changes after.
- Do NOT invoke other skills or fetch a GitHub issue to produce this file — direct text in, overview out, always.

## Halt conditions

- HALT if no requirement text is provided and the user does not supply one.
- HALT if, after writing, the overview file does not exist or is empty at the resolved path — report the failure; never claim success when the file was not written.
