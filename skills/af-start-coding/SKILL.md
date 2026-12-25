---
name: af-start-coding
description: 'The working rules for writing or changing code in any repository, also when nobody is there to answer: which rule wins, exact scope, actions that need approval written in the task, error handling, security, trust boundaries, tests that failed first, and what counts as done. Use when implementing a feature, fixing a bug, refactoring, or reviewing code, even when the change looks small and the request names no standard.'
---

# Start coding

Rules for every change to code, in any language. They hold for a person at the keyboard and for an agent running alone at night. When you review code, use the same rules as a checklist.

## Which rule wins

1. **The task**, as written, with the decisions it records.
2. **The repository**: linter, formatter and type-checker config, then `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md` and similar. Read them before the first edit.
3. **The code around your change**: its names, structure, error style and test style.
4. **This skill**, then the habits of the language.

When two rules here pull apart: correct and safe first, then readable, then consistent, then short.

## Before you write

- Say in one or two sentences what will be different when you are done, and how someone could see it. When the task lists criteria, use those.
- Find the code path the product really runs for this case, from its entry point to where the behaviour is decided. Change it there, and look at who else calls it.
- Look for an existing function, type or pattern before you write a new one.
- When something is unclear, choose what fits the task and the code best, note the choice in your report, and carry on.

## Scope: the task and nothing else

- Change only what the task needs. Every changed line should be explained by it.
- When the task names the function, file or behaviour to change, that is the whole job. The reason it gives says why, not what else to do: callers that could now use the new ability stay as they are, and go in the report.
- Leave the neighbours alone: no reformatting, renaming, tidying, or fixing another bug you come across, even a one-line one, even when it makes an existing test fail. Report it with its file and line.
- When the cause sits in a shared layer, fixing it there is in scope: that is the bug. Check its other callers.
- Add no option, layer or abstraction for a need nobody has stated.
- Edit files in place, never through a copy next to the original. Remove what your change left unused, and every temporary file you made.

## Actions that need approval

Do these only when the task itself says they are approved:

- adding, upgrading, removing or installing a dependency;
- changing a database schema, or running a migration;
- deleting files or data you did not create;
- changing CI, build, deployment or infrastructure config;
- changing a public contract beyond what the task asks: routes, response shapes, exported signatures, event payloads;
- changing sign-in, permissions, payments, or how personal data is handled;
- any command that acts outside the working tree: a deploy, a write to a shared service, a non-local database.

A task that needs such an action without saying it is approved has not approved it. Leave that part undone, finish everything else, and write under `## Cần người làm` in your report exactly what is needed, why, and what remains once it is there. Do not reach the same effect another way, such as copying a library's code in, and do not leave code that breaks because the missing part is not there.

A secret you find in the code goes in the report too, by file and line, never by value.

## Writing the code

- **Names** say what a thing is or does: `fetchOrders`, `isExpired`, `totalCents`. A number or string with a meaning gets a named constant.
- **Early exits**: handle the invalid cases first and return, so the main path stays flat. A third level of nesting is the sign to extract a function.
- **One job per function.** If its description needs "and", split it.
- **Dependencies are visible**: pass them in. Keep I/O, time and randomness at the edges, and the logic in between plain.
- **Do not change your caller's data.** Return a new value, unless the code around you clearly works in place.
- **Precise types.** No escape hatch such as `any` where the type can be known.
- **Independent async work runs together**; work that needs an earlier result stays in order.
- **Duplicate once, extract the third time**, and only when the cases are the same idea.
- **Comments follow the repository.** Where it has no habit, write one only for a reason the code cannot show: a workaround, a limit from outside, a surprising choice. Never narrate the code, and never leave commented-out code.

## Errors

- Handle the failure paths, not only the good one.
- Fail early with a message that names what was wrong and with which value, unless that value is secret.
- Never swallow an error. Catch only what you can handle, and keep the original cause when you raise it again.
- What a user sees holds no stack trace, query or internal path. Log those instead.

## Trust boundaries and security

- Decide where outside data enters: user input, network, files, storage, a model's answer. Check its shape there, once, and trust it inside.
- Check permission where the resource is served, not only in the interface.
- Never build a query, a shell command or HTML by joining strings with outside data. Use parameters, argument lists and the escaping made for that output.
- Secrets come from the environment or a secret store. They never enter code, logs, tests or reports.

## Tests

- For new behaviour and for a fix, write the test first and see it fail for the right reason. A test that never failed proves nothing.
- Test what the code does, not how: the normal case, at least one refused or edge case, and what must stay the same.
- Name each test by its behaviour: "refuses an expired code".
- Use the repository's test tools and folders. Mock only what you cannot run.
- When a test fails, fix the code. Change a test only when the task changes the behaviour it describes, and say so.

## Done

You are done when all of this is true:

1. Each thing the task asks for works on the real code path, and you saw it work: a test, a script's output, a response, a screen.
2. The checks for the code you touched pass: its tests, types and lint. A check that failed before you started is named, not fixed.
3. You listed every changed and new file as your last step (`git status --short` in a Git repository), read the whole change once more, and deleted each file of your own that the task does not need.
4. The report says what changed, how you know it works with the real output, what you decided, and what is left for a person.

Report what happened, not what should have. If something does not work or was not tried, say so. Write a worklog only where the repository keeps them, in its own format.

Branches, commits and pull requests are not part of this skill.
