---
name: af-brainstorm
description: 'Brainstorm a raw request with the user before anything goes to Agent Fleet: there is no plan and no task yet, only an idea, a complaint or a one-line ask. Ground it in the workspace and how the product runs, lay out two to four approaches with what each costs and how it could be proven here, let the user choose, pin the expected output with concrete examples, check each outcome can actually finish unattended, then slice it into tasks for af-fleet-task (or a spike when it cannot be pinned yet). Use when the user says "brainstorm", "bàn ý tưởng", "tôi muốn làm X nhưng chưa biết làm sao", "có yêu cầu này", "nghĩ giúp cách làm", "từ yêu cầu ra task", or brings a request with no plan, even if they never say brainstorm.'
---

# Brainstorm a request into fleet-ready work

A task given to Agent Fleet finishes only when its goal is clear, its expected output is pinned, and its proof can run on this machine. A raw request has none of these yet. If it goes straight into a task, the gaps get filled by agents guessing: the developer loops on a goal it cannot prove, or the rescuer picks a product choice the user never made, and the pull request is not what the user wanted.

This skill closes those gaps **with the user, before any task exists**. It ends by handing over to `af-fleet-task`, which writes and creates the tasks. It never creates tasks itself.

Work in the user's language. Keep each turn short: a few lines and at most two questions.

## 1. Read the ground (silently)

- If the `agent-fleet` tools are here, call `list_repositories` and `list_agents`, then `get_task_writing_guide` for the repository the request most likely touches. Read the workspace context it returns, above all **"How the product runs"**: which services start, which test accounts exist, what agents cannot reach. That is the list of what can be proven.
- If this session can read the code, take a quick look at the files the request touches: where the behaviour lives today, which tests exist. Minutes, not an hour. If it cannot (a chat with no code access), use the project's knowledge files, and ask the user where something lives instead of guessing.
- If the daemon is not running, say so in one line and carry on: brainstorming does not need it, only the hand-over does.

## 2. Restate the problem

Write back, in three lines at most:
- **Who** this is for and **what is worse today**, in their terms.
- **What changes** for them when it is done.
- **What must not break.**

Ask only what you need to fill these: one or two questions at a time, the ones that change the outcome most. Stop asking as soon as you could tell a finished result from an unfinished one. If the user only knows the symptom ("chat chậm", "user hay bỏ ngang"), the first outcome may be to measure it: say so.

## 3. Open up: two to four approaches

Lay out the real options side by side. Always consider the **smallest slice that is useful on its own**, and a **spike** when something important is unknown (which library, whether the model can do it, where the data comes from).

| | Approach | What changes (repositories) | Size | Risk | How it would be proven here | Leaves out |
|---|---|---|---|---|---|---|

- **Size:** how many tasks, and whether any one task would pass about 15 files or 500 lines; then it needs splitting.
- **Risk:** Low / Medium / High as `af-fleet-task` defines it (auth, payments, migrations, contracts, CI are High).
- **How it would be proven here:** the kind of evidence an agent can produce with what "How the product runs" lists: a test, a script's output, a request and response, a screenshot. An approach that can only be proven on production, a real phone or a service agents cannot reach says so: it will loop or need a person.

Recommend one, in one line, and say why. The user chooses.

## 4. Close down: record the decisions

Once the user picks, write down:
- **Decisions:** each product or design choice made here, in one line. These go into the task descriptions word for word, so no agent has to decide them again.
- **Rejected:** each option not taken, and why, in one line. This stops a later agent or reviewer from proposing it again.

## 5. Pin the expected output

For each outcome, ask the user to confirm **concrete examples**, not adjectives:
- an input and the exact result they expect (a screen state, a response body, a printed line, a number);
- one bad or edge input and what should happen;
- one thing that must behave as today.

When the result comes from a model, agree on the inputs, the number of runs and the threshold. Then write each outcome's requirement with `af-write-requirement` (Goal, and the "Achieved when" table with its "Today" column): the confirmed examples are its checks, so do not invent other ones. If the user cannot give an example, the outcome is not ready: it becomes a spike, or a question to settle first.

## 6. Check each outcome can finish unattended

`af-write-requirement` already tests each check: it would fail if the work were wrong, it fails today for the right reason, and it needs nothing the workspace context does not list. On top of that, an outcome goes to the fleet only when:

| Check | Passes when | If not |
|---|---|---|
| The developer can run its proof | the commands the proof needs are in the repository developer's allowed commands (`list_agents`) | name the command to allow, or suggest `af-setup` for a missing service or account |
| Small enough | one pull request someone can review in one sitting | split it, or group it as a parent task with sub-tasks |
| No open decision | step 4 settled every product choice it needs | ask now, or make it a spike |

An outcome that fails any of these is the kind of task that loops until its rounds run out. Fix it here, where it costs a question, not there, where it costs a night of agent runs.

## 7. Slice and hand over

- One outcome = one task. Several outcomes in one repository that ship together = one parent task with sub-tasks. Order with `depends_on`. Put the slice that is useful on its own first.
- Write the brainstorm note (below). Save it where the project keeps such documents; otherwise `requirements/<slug>.md` in the main repository, or give it in the reply when this session cannot write files.
- Then follow `af-fleet-task` to turn the note into tasks: it shows the draft table and creates nothing until the user says yes. Every decision from step 4 and every example from step 5 goes into the task descriptions.

**Nobody there to answer** (a scheduled or unattended run): do not brainstorm alone. Write the note with the approaches, your recommendation and the open questions, mark it `status: needs-input`, and create no tasks.

## The brainstorm note

```markdown
# Brainstorm: <short title>
status: ready | needs-input · <date>

## Problem
For: <who> · Today: <what is worse> · After: <what changes> · Must not break: <...>

## Approaches
| | Approach | Repositories | Size | Risk | Proof here | Leaves out |
|---|---|---|---|---|---|---|
Chosen: <letter> — <why, one line>

## Decisions
- <product or design choice, one line each>

## Rejected
- <option> — <why not>

## Expected output
1. <outcome>
   - Example: <input> → <exact result>
   - Edge: <input> → <result>
   - Unchanged: <behaviour that stays as today>

## Requirements
<one af-write-requirement block per outcome, or a link to each saved requirement>

## Readiness
| Outcome | Developer can run the proof | Small enough | No open decision |
|---|---|---|---|

## Tasks to create
| # | Title | Type | Repository | Depends on | Spike? |
|---|---|---|---|---|---|

## Open questions
- <question> — assumed: <...>; if different: <what changes>
```

## Keep it light when it is small

If the request is already one clear outcome with an obvious proof ("đổi label nút này", "thêm field X vào response"), skip steps 3 and 4: confirm one example, check readiness in a line, and hand straight to `af-fleet-task`.
