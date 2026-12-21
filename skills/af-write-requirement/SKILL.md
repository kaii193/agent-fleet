---
name: af-write-requirement
description: 'Turn a request, idea, issue, or vague task into a precise requirement built on exactly two things — the GOAL (the outcome wanted and why) and the ACHIEVEMENT check (how anyone, including an agent working unattended, can tell the goal is met: a pass/fail command, a number to beat, or observable evidence). Interviews the user when the goal is unclear instead of guessing. Use whenever someone asks to write, tighten, or clarify a requirement, spec, task brief, acceptance criteria, success criteria, definition of done, or a prompt to hand to an agent — "viết requirement", "viết yêu cầu", "chốt yêu cầu", "tiêu chí hoàn thành", "làm rõ task", "brief cho agent". Use when planning or coding work has no measurable definition of done yet, even if the user never says "requirement".'
---

# Write a requirement: goal + achievement

A capable agent does not need a long prompt. It needs two things: a clear **goal**, and a way to **check for itself** that the goal has been reached. With both, it can work until the check passes and stop on its own. Without the check, it stops when it *believes* it is done, and someone has to watch it. Everything else in a requirement either supports those two things or is noise.

So the job of this skill is to produce the shortest document that pins down:

- **Goal** — the outcome, in the user's terms, plus why it matters. It describes the end state, not the steps.
- **Achieved when** — the checks that prove the goal is met. Each one gives a yes/no answer or a number, and you can see the result without trusting anyone's word.

## Process

### 1. Ground the request

Read the request, then take a quick look at the codebase or documents it touches. Find the real file paths, the existing test, build, and lint commands, and the current behaviour. A check that says "run the tests" is useless if you do not know which command runs them. Spend minutes on this, not an hour.

When the work runs in an Agent Fleet workspace, the workspace context you were given has a **"How the product runs"** section: how each service starts, which shared services and test accounts exist, and what agents cannot reach. It is the list of what the implementing agent can actually do. Read it before writing checks, and judge every check against it in step 3.

### 2. Decide whether the goal is clear enough

The goal is clear enough when you could tell a finished result from an unfinished one. If you cannot, do not invent the missing pieces. A plausible guess becomes a requirement nobody asked for.

- **Someone is there to answer (interactive session):** interview them. Ask one or two questions at a time, starting with the ones that most change the outcome: who benefits, what changes for them, what "good enough" means, and what must not break. Stop as soon as you could write the checks. Usually three to six questions are enough.
- **Nobody is there (headless or agent run):** write the best draft you can, set `status: needs-input`, and list the unanswered questions under **Open questions**. For each question, say what you would assume and how that assumption changes the work. That way a human answers in seconds instead of rereading everything.

### 3. Write the achievement checks

This is where requirements usually fail, so be demanding.

Each check is one of these:
- **A command with an expected result:** `pnpm test -- search` passes, or `curl /health` returns 200 with `{"status":"ok"}`.
- **A number to beat:** p95 latency under 200 ms on fixture X, or bundle size no more than 250 kB.
- **Observable evidence:** a screenshot showing Y, or log line Z appears once per job. Use this only when the first two are impossible, and say what the evidence must show.

Test every check against two questions before you keep it:
1. **If the work were wrong, would this check fail?** If not, it is decorative. Make it sharper or drop it.
2. **Could this check pass without the change?** If yes, it does not measure this change. Answer it concretely: write down what the check shows on today's code. A check of new behaviour must fail today, for the right reason (a wrong value, not a crash or an unknown flag). A must-not-break check must pass today.

Prefer checks the implementing agent can run itself and read the output of. A check only a human can run means a human has to be present. If that is unavoidable, say so. The same goes for a check that needs a state the agent cannot reach from where it works: another branch, production, a service that is not running locally. List those as manual checks, not as achievement checks. When a "How the product runs" section exists, it decides this: a check that needs a service, an account or a screen it does not list, or lists as out of reach, is not an achievement check. When judging whether a task is ready, send it back naming the check and what it needs.

Go through the real path the product uses: the endpoint, the screen, the function the app calls at startup. A fake or mock is fine for an outside service or an error path, but a check built only on fakes can pass while the real behaviour is wrong. When the result comes from a model, give the inputs, the number of runs and the threshold, so nobody has to judge what counts as noise.

Cover three kinds of check: the main behaviour, at least one error or edge case, and at least one check for what must not break (the existing suite stays green, or an untouched API still answers the same way). Goals are usually additive, and regressions are where unattended work hurts.

### 4. Name the edges

- **Out of scope:** what a reasonable person might assume is included but is not. This stops scope creep before it starts.
- **Constraints:** things you cannot change, and only when they are real. Examples: do not change the public API, no new dependencies, it must run on Windows.

### 5. Write the brief

Finish with a **Brief**: three to six lines that hold the goal and the checks, ready to paste as the whole prompt for a fresh agent session. If the brief needs more than that, the goal is probably several goals. Say so and split it.

## Output

Write in the language the user writes in. Save the requirement where the project keeps such documents. If there is no such place, save it to the path the caller gave you, and otherwise to `requirements/<slug>.md`. Use this structure and drop any section that would be empty, except Goal and Achieved when:

```markdown
# Requirement: <short title>
status: ready | needs-input

## Goal
<1–3 sentences: the end state and who it is for>
Why: <the reason this matters — what is worse today>

## Achieved when
| # | Kind | Check | How to verify | Passes when | Today (before the change) |
|---|------|-------|---------------|-------------|---------------------------|
| 1 | new | <what is true> | <command / measurement / evidence> | <exact expected result or threshold> | <fails: what it shows now> |
| 2 | error/edge | <what happens on bad input or failure> | <command> | <expected result> | <fails: what it shows now> |
| 3 | must not break | Nothing existing breaks | <suite / smoke command> | <green / unchanged output> | passes |

## Out of scope
- <thing people might assume is included>

## Constraints
- <real, non-negotiable limits only>

## Open questions
- <question> — assumed: <assumption>; if different: <what changes>

## Brief
<3–6 lines: goal + how to verify, written as the prompt for the agent that will do the work>
```

## Weak vs strong

| Weak | Why it fails | Strong |
|------|--------------|--------|
| "Search should be fast" | No number, nothing to run | "`pnpm bench search` reports p95 < 150 ms on `fixtures/10k-listings.json`" |
| "Add tests" | Tests can pass without exercising the change | "A test that fails on `main` and passes on this branch covers an expired token returning 401" |
| "Improve the login UX" | A direction, not a goal | Goal: "users who mistype a password can recover without contacting support". Check: "after 3 failures a reset link is shown; e2e `login-reset.spec` passes" |
| "Works correctly" | Restates the wish | One check per observable behaviour, each with its expected output |

## When the user only wants a quick one

If the request is tiny and obvious, for example "rename this flag", do not produce a ceremony. Give the goal and one check in two lines. The format serves the work, not the other way round.
