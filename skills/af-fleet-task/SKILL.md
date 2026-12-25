---
name: af-fleet-task
description: 'Hand work to the Agent Fleet agent team through its MCP server and follow it — turn a request, plan or GitHub issue into well-formed Agent Fleet tasks: pick the main repository, match the workflow to the risk (Quick, Standard, High risk, or a goal-only task), write the description as a task prompt and the goal as evidence the repository''s developer agent is actually allowed to check, confirm before creating, then report how to follow each task. Use when the user says "giao cho Agent Fleet", "tạo task cho agent", "cho đội agent làm", "đẩy việc này cho fleet", "chạy qua đêm", "fleet task", or wants work done by the background agents instead of in this session, even if they never name the MCP tools.'
---

# Hand work to Agent Fleet

Agent Fleet runs a team of Claude Code agents in the background: a supervisor, a planner, developers bound to repositories, and a reviewer. They work in git worktrees and, for repositories set to land by pull request, push a branch and open a PR against the repository's target branch. A person merges it. This skill writes good tasks for that team through the `agent-fleet` MCP tools:
- `list_repositories`, `list_workflows`, `list_agents` (read);
- `check_task` (read-only): the intake a task would get, run on a draft, so you fix it with the user before handing it over.
- `create_task` and `update_task` (write). A new task created with the `checked` of `check_task` is queued at once; any other new task is checked by the supervisor at once and, when ready, waits in **Queued** to run in priority order. With `hold: true` it waits **On hold**, unchecked, until the user drags it to Queued in the app;
- `list_tasks`, `get_task`, `get_sweep_report` (follow);
- `start_tasks` (start On hold tasks or resume Stopped ones, only when the user asks);
- `mark_done_elsewhere` (close a task whose work was done outside it, with the commit or the merged pull request; only when the user says so, it cannot be undone, but calling it again with another reference corrects where the work was done);
- `delete_tasks` (delete tasks the user names, for example duplicates or finished ones; GitHub is not touched).

A task given to unattended agents succeeds or fails on two things: a clear **goal**, and a **check the agent can run itself**. Without a runnable check, an agent stops when it *believes* it is done and nobody is there to notice. So most of this skill is about writing that check honestly.

If the `agent-fleet` tools are not available in this session, say so and stop. Do not fall back to doing the work here unless the user asks.

## 1. Read the team before writing anything

Call `list_repositories`, `list_workflows` and `list_agents` once. From them, note:
- the repository names, and which workspace and role each has;
- the workflows by name and their steps (which steps wait for a person);
- for every repository you will touch, **which developer agent works there and its `allowedCommands`**. These are the only commands that agent can run to prove a goal.

Then call `get_task_writing_guide` with the main repository. Besides this guide, it returns the repository's **workspace context**: how the repositories fit together, and a **"How the product runs"** section (how each service starts and on which port, which shared services and test accounts exist, how the services reach each other, what agents cannot reach). Read that section before writing any "Done when" line, and note for each repository you will touch:
- which kinds of proof an agent can produce there: a screenshot (the app starts and a test account signs in), a request and response (the API starts), a script or command output;
- which services and accounts a criterion would need, and whether they are listed as available;
- what is listed as out of reach.

When the workspace has no context file, or it has no "How the product runs" section, nothing tells you what the agents can prove. Say so to the user, ask how each criterion can be proven, and suggest running the `af-setup` skill before creating tasks that need the app running.

## 2. Shape the work into tasks

- **One outcome = one task.** A task may span several repositories: name the repository that owns the change as the main one, and the planner orders the rest (the workspace `AGENTS.md` says who owns what). Do not split one feature into one task per repository; the planner already does that, in dependency order.
- **Split only unrelated outcomes.** Two features that could ship independently are two tasks. Related work in one repository is one task, or one parent task when the diff would be too large to review. Never cut it into small tasks that only wait for each other.
- **Order with `depends_on`, not by timing.** If task B needs task A's result, create A first and pass A's id in B's `depends_on`. In the same repository and target branch, B starts as soon as A is finished, on top of A's open pull request: B's worktree already holds A's code, B's pull request shows only B's change, and it merges after A's. B waits for the merge on its own when A is in another repository or targets another branch, or when B depends on two pull requests that do not build on each other.
- **Use `wait_for_merge` only when the merged version is truly needed**, for example when B uses something released or deployed from the target branch. Leave it out otherwise: it makes B wait for a person.
- **Several related tasks in one repository = one parent task (epic).** When two or more tasks build one feature in the same repository (they depend on each other, share a data model, or would ship together), do not let each open its own pull request. Group them:
  1. Create the **parent** first: `create_task` with `integration_branch` (a clear feature branch, e.g. `feat/findy-memory`), a title naming the whole feature, `risk: "high"`, and a description saying what must work once all parts are together. Its "Done when" list covers the whole feature end to end, as behaviour. Never put "the whole suite passes on the integration branch" in a goal: the developer works in a worktree and cannot prove the state of a branch, so that goal can only end "not met". The repository's gates and Agent Fleet's own landing check cover the full suite. Agent Fleet pushes the integration branch to GitHub right away, as the base for the sub-tasks.
  2. Create each **sub-task** with `parent` set to the parent's id, still ordered with `depends_on`.
  3. A sub-task never opens a pull request. When its review is clear it is pushed as `<integration branch>--<sub-task>` and merged into the integration branch, and tasks that depend on it start at once from that branch, without waiting for a person.
  4. When every sub-task is merged, the parent runs the developer on the whole branch (no new planning), then a deep review, and opens **one** pull request from the integration branch into the target branch. That pull request lists the sub-tasks; a person merges only that one.
  A parent and its sub-tasks live in the same repository. Work in another repository is a separate task, or a separate parent there.
- **Keep each pull request reviewable.** A reviewer, person or agent, misses more in a large diff. When one task would likely change more than about 15 files or 500 lines (not counting lockfiles, generated files and snapshots), split it: by outcome into separate tasks, or into sub-tasks under a parent task when they ship together. A change that is large by nature (a rename across the code, a generated client, a dependency bump) stays one task: say so in the description so the reviewer knows the bulk is mechanical, and name the few files that hold the real change.
- **Set `priority`** (P0 urgent … P3 low, default P2). The supervisor pulls higher priorities first.
- **A GitHub issue?** If the repository already has an issue source on a label (the Team tab in the app), tell the user that labelling the issue is enough, because creating a task here as well would duplicate it. Otherwise paste the issue body as the description and keep its number as `#123` (or the issue URL): the PR then says `Refs #123`. Repositories whose CI requires an issue link (mvp) are sent back as needs input when the task names none.

## 3. Risk and workflow

Tasks go to a backlog. The supervisor checks each one is ready, judges its risk, and runs the workflow mapped to that risk, so normally you **leave `workflow` empty**. Set `risk` only when you know better than the supervisor (it then skips its own judgement). Force a `workflow` only when the user asks. Use `goal_only` for small tasks that need no plan.

Risk belongs to the change, not to how sure you feel. The default mapping is:

| Risk | Typical change | Workflow |
|---|---|---|
| Low | Docs, copy, small isolated fix, a change behind a flag, tests | **Quick** (develop → review), or `goal_only` when the goal says everything |
| Medium | Ordinary product logic; cache, prompts, config | **Standard** (plan → develop → review) |
| High | Auth, payments, data migrations, contract changes (`openapi.yaml`, `ERD.md`), CI, release | **High risk** (plan with an extra risk pass, develop, then a deep review) |

When unsure between two tiers, take the higher one and say why in one line. If the supervisor sends a task back as **needs input**, its reason says what is missing: fix the task with `update_task` (it then returns to the backlog), not by creating a new one.

### Task type

Name the task's type first. The type sets which "Done when" lines are required and what proves them. A task that lacks a required line is not ready.

| Type | Required "Done when" lines | Usual proof (a command is one form, not the only one) | On today's code |
|---|---|---|---|
| feature-api | new behaviour; an error answer (4xx/5xx); must not break | script that calls the API and asserts status and body | fail / fail / pass |
| feature-ui | new behaviour; empty or error state; mobile and desktop when both exist | test or browser script that asserts the DOM; a screenshot only as extra evidence | fail / fail / pass |
| llm-behavior (prompts, agent YAML, routing, memory, extraction) | expected output on concrete inputs; a "reverse" input that must NOT trigger it; existing eval still at threshold | eval command against the real model, runs and threshold written in the line | below / below / at threshold |
| bugfix | the bug reproduced; must not break | test or script that reproduces exactly the reported bug | fail / pass |
| feature-cli (a command, installer or script people run) | new behaviour; a wrong argument or missing input prints a clear error and changes nothing; must not break | script that runs the command non-interactively (flags such as `--yes`, or input piped in) in a temporary folder and asserts the printed lines and the files it leaves; drive an interactive prompt through `tmux` only where the developer's shell has it | fail / fail / pass |
| data (migration, backfill) | applies; safe to run again; existing rows still right; when it walks every row, it finishes on a fixture of realistic size | script against the local test database, then a query | fail / fail / pass / fail |
| refactor (no behaviour change) | must not break; the structural goal | existing tests plus a script that checks the structure | pass / fail |
| maintenance (CI, conflicts, dependency bump) | the failing CI step passes | the same command that CI step runs, run locally | fail |
| docs, skill, BRD | required content present; format valid | the repository's validator plus a content check | fail / pass |
| spike (requirement still unclear) | the questions answered; a recommendation | a report; no code is merged | — |

#### Proof templates

Write each "Done when" line as `<behaviour> — Proof: <how> → <what it must show>`, and plan its command (for `check_task`) from the same template. Fill the angle brackets; keep the rest.

| Type | Line template | Planned command |
|---|---|---|
| feature-api | `<who> calls <METHOD /path> with <case> and gets <status> with <field = value> — Proof: curl <METHOD /path> as <account> → status <n>, body has <field = value>` | a test or script in the repository (the developer writes it; name its file) that starts and stops the app itself, calls the endpoint and exits 1 unless status and field match |
| feature-ui | `<who> on <screen>, <state>, sees <text or element> — Proof: screenshot of <screen> in <state>, plus a Playwright check → the page shows <text>` | the repository's Playwright test for that screen, asserting the text; `(kiểm tay)` only for how it looks |
| llm-behavior | `asking <input> gives <expected answer or block> — Proof: eval <file or cases> on the real model, <n> runs → at least <threshold>` | the eval command with its threshold, exiting 1 below it |
| bugfix | `<the steps of the report> no longer <wrong result>; it <right result> — Proof: script reproducing the report → prints <right result>` | that script, exiting 1 while the bug is there |
| feature-cli | `running <command> <args> <does what> — Proof: run it with <flags> in a temp folder → prints <line>, leaves <file>` | a script that runs it non-interactively and checks the output and the files |
| data | `<migration> applies and running it again changes nothing — Proof: run it twice on the test database → <query> returns <n>` | a script that runs it twice and checks the query |
| refactor, maintenance | `<structural goal or CI step> — Proof: <command> → <its summary line>` | that command |

"On today's code" is what each line's proof must show before the change. A proof of new behaviour that already passes on today's code measures nothing. A proof that errors (unknown flag, missing service, import error) is broken, not failing. Use a **spike** when the end state cannot yet be written as behaviour: its report becomes the next, real task, instead of a developer guessing the requirement while coding.

## 4. Write the task

The rules below for acceptance criteria (AC) and proof are the **default**. When the user or the task asks for something different, such as keeping a test, running an existing suite, or a manual check in a real environment, follow the task and say in one line which default it overrides.

- **Title:** outcome-first, under 80 characters. For example "Saved searches send an email when a new listing matches", not "Implement alerts".
- **Description:** a task prompt, not a story.
  - The first line starts with `Tóm tắt:` and holds one to three plain Vietnamese sentences on what the user gets: no file name, no function or command, no technical term. The task page in the app shows this line at the top, and folds the rest away as the full brief for the agents.
  - The end state and who it is for: one to three sentences.
  - Constraints that are real: an API that must not change, no new dependency, which repositories are in scope.
  - A **"Done when"** list: these are the acceptance criteria, and the reviewer checks the code against them.
    - One observable result per line, written as behaviour: "after signing the handover in AI mode the chat does not reload and the URL keeps `/ai-mode`". Never "improve", "faster", "more stable" without a number.
    - At least one line for "what must not break", and for new behaviour at least one error or edge line. Follow the task type table for the full set.
    - Each line names its proof and what that proof shows on today's code, for example "— proof: `scripts/check_journey_warmup.py` prints `8 candidates · PASS`; today it prints `0 candidates · FAIL`".
    - Every line's proof must be one the workspace context says agents can produce in that repository. A line whose proof needs a service, an account or a screen the context does not list, or lists as out of reach, is not a "Done when" line: put it under "Manual checks when merging", or ask the user to make the environment ready first.
    - Nothing that only a person or a real environment can check (a production database, a real phone, a live third-party service). Put that under **"Manual checks when merging"** in the description; it never goes into the goal. Model output is not one of these: follow the model-output rules under Goal.
    - Agent Fleet checks every line at intake, before the task is handed over: it plans one command per line and runs it on the target branch, where it must fail. A line with no command that can check it stops the task at intake; if the person accepts checking it by hand on the pull request, end the line with `(kiểm tay)`. A command that already passes there also stops it: the line does not say what must change.
    - Each "Manual checks when merging" line goes into the pull request; the ones to do before merging become boxes, and the PR Reviewer Worker waits for those boxes. Start each line with one label: `[before-merge]` for a setup that must exist before merging (only a person can confirm it, and the pull request waits), `[after-merge]` for a step after the merge (listed apart, never blocks), `[note]` for something to know. A line without a label is read by its wording and may block. List only checks that truly need a person or a real server; write `- none` when there are none.
  - The issue number (`#123`) or link, if there is one.
- **Target branch** (`target_branch`): leave empty for the repository's default, set in `repositories` of gofind-method's `agent-fleet/team.json` (today: mvp `main`, also `dev`; gf-assistant-server `dev`; gofind-brd and gofind-method `main`). Set it only when the repository allows more than one and the user names one, for example `dev` for mvp. A branch the repository does not allow is refused.
- **Goal** (`goal`): the proof. The implement step loops on it until a separate checker sees it met.
  - Write it as **evidence**, using only commands in that repository's developer `allowedCommands`. It proves the core of the "Done when" list, not every line; the reviewer covers the rest.
  - The proof is **unit tests the developer writes for this change**, not the repository's existing test files: name the behaviour they must cover, including an edge or failure case. The developer writes the tests before changing the code, runs them once and quotes the failing summary line, then makes the change and quotes the passing summary line. Never ask for the whole suite, integration or end-to-end tests, or anything that needs real services.
  - Ask for the **summary line** each command prints (for example "1 file, 6 tests passed", or lint reporting no errors). Never ask for exit codes: a command that succeeds prints none, and the developer cannot run `echo $?`.
  - Never ask for anything that needs git, because the developer cannot run it: no diff, no "this file is unchanged", no "no test file was added", no branch name. Describe the end state of the files instead, such as "`AiModeMobileBar.tsx` uses `py-1`".
  - Never ask for the full output to be pasted. The checker reads the goal word for word and fails it on the wording alone.
  - Agent Fleet refuses a goal that asks for a git command, an exit code, the whole test suite or the full output.
  - The developer deletes those tests once they pass. Ask for a test to stay only when the task itself is to add one.
  - **Changes whose result comes from a model** (prompts, agent YAML, routing, classification, extraction, summaries):
    - The "Done when" list names the expected output on concrete inputs with a threshold over several runs, for example "question #2816 routes to `law` in 3 of 3 runs; the routing eval set is at least 90% right; no question changes answer between runs". Never "routes better".
    - The goal asks for unit tests with a fake model for the code around the model AND a run of the repository's eval command against the real model, for example `.venv/Scripts/python scripts/routing_eval.py --runs 3`, quoting its summary lines. The goal is not met while a threshold is missed.
    - When the developer has no allowed eval command, the task is not ready: name the command to allow, or first create a task that writes a small eval set.
    - Keep the eval small and the runs between 3 and 5, because every goal round calls the model again.
  - If the developer has **no allowed command** that can check the work, do not invent one, and do not write a goal checked by reading files or a diff: the checker cannot confirm it, so the run ends "not met" after every round. The task is not ready. Tell the user which command to allow (agent setting: Allowed commands) or which service the repository's `setupCommands` must start, or turn it into a spike.
  - Never ask for a state the developer cannot reach from its worktree: another branch, production, a server or database that is not running locally.
  - A goal the agent cannot possibly check makes it loop and then stop as "not met". That costs money and proves nothing.
- **Acceptance commands** (`acceptance`): commands that are part of the task's proof. After the developer finishes, a **verifier** (an agent that knows nothing of the developer's run and reads none of its notes) reproduces every "Done when" line itself and runs these commands in the worktree with the repository's real `.env`. Any failure sends the work back to the developer. Code review happens on the pull request, not in this step.
  - Use them to prove the feature on the code path the product really uses, for example a script that calls the real model or embedding through the same entry point the server uses, not an internal helper.
  - A completion criterion does not have to be a command. Every "Done when" line needs **proof**, and the proof takes the form that fits: a screenshot of the screen in the state the line describes, a request with its response, a script's input and output, or a command's summary line. QC shows each line met with that evidence before the task is done; a line with no evidence is not met.
  - Add an acceptance command when a command is the natural proof, and always when the result comes from a model or a real service. A task with neither criteria nor an acceptance command has nothing that says it is done, and its pull request is not merged by itself.
  - When you do add one, each acceptance command prints one summary line that says PASS or FAIL, so no model has to interpret it. It lives in the repository (for example under `scripts/`) and stays there, because it is the acceptance command; the throwaway unit tests of the goal are still deleted.
  - Before you create the task, the command must run on today's code and fail for the right reason (see "On today's code" above). Run it yourself when this session can; otherwise say in the task that it has not been run yet.
  - Never repeat the repository's gates (lint, the whole test suite): Agent Fleet runs those itself; they show nothing else broke, not that the task is done.
- **Rounds** (`goal_rounds`): leave the default (4) unless the user asks; use 3–5 for small, clear tasks.
- **Review on goal-only tasks** (`review: true`): for anything a user will see.

### Example

A task in mvp written with the defaults above:

```
Title: Signing the handover in AI mode does not reload the chat (#1385)

Description:
  Tóm tắt: Người thuê ký biên bản bàn giao xong vẫn ở nguyên cuộc trò chuyện đang mở,
  không phải chờ trang tải lại từ đầu.

  In AI mode, after a tenant signs the handover record, they stay in the same chat;
  today the AI mode layout mounts again and the chat reloads.
  Constraints: mvp only; no API change; no new dependency.
  Done when:
  - After signing the handover in AI mode, AiModeLayout does not mount again and the URL keeps the /ai-mode prefix
  - Signing the handover outside AI mode works as before (must not break)
  Manual checks when merging:
  - Try it once on a real phone
  Refs #1385

Goal:
  Unit tests you write for the AI mode handover route pass: one shows AiModeLayout is
  not mounted again after signing, one shows the URL keeps /ai-mode, and one covers
  signing outside AI mode. Write the tests first and see them fail before the change.
  Run only those tests with
  `pnpm nx test go-find-web --run <your test file>` and `pnpm lint`.
  Quote each command's summary line, then delete the tests.

Acceptance:
  `pnpm nx test go-find-web --run <spec kept in the repository as the acceptance command>`
  (today: fails because AiModeLayout mounts again)

Rounds: 4
```

A second task, in gf-assistant-server, whose result comes from a model, written with the model-output rules:

```
Title: Questions about tenancy law route to the law agent (#2816)

Description:
  Tóm tắt: Câu hỏi về luật thuê nhà được trợ lý chuyên về luật trả lời, thay vì đôi khi
  nhận câu trả lời chung chung.

  Today the router sends some tenancy-law questions to the general agent. After this
  change they reach the `law` agent.
  Constraints: gf-assistant-server only; no new dependency.
  Done when:
  - Question #2816 routes to `law` in 3 of 3 runs
  - The routing eval set is at least 90% right
  - No question in the routing eval set changes answer between runs
  - Questions that routed to other agents before still route there (must not break)
  Refs #2816

Goal:
  Unit tests you write, with a fake model, cover the routing code around the model:
  one for the `law` route, one for an unknown route falling back to the general agent.
  Write them first and see them fail before the change. Run only those tests with
  `.venv/Scripts/python -m pytest <your test file>`. Then run
  `.venv/Scripts/python scripts/routing_eval.py --runs 3` against the real model. The
  goal is not met while question #2816 misses `law` in any run, the eval set is below
  90% right, or any question changes answer between runs. Quote the summary line of
  each command, then delete the tests.

Acceptance:
  `.venv/Scripts/python scripts/routing_eval.py --runs 3`

Manual checks when merging:
- none

Rounds: 4
```

## 5. Check at intake, with the user, before handing over

The user is here only now: after `create_task`, nobody can fix the task itself, and a problem found later ends as a draft pull request with a question. So do the supervisor's check yourself, here, and let Agent Fleet run its own:

1. **Review each task as the supervisor would**, reading the workspace context and the repository where you can:
   - the description starts with a `Tóm tắt:` line that someone who does not code understands;
   - every "Done when" line ends with `— Proof: <a request, a screen or a script, and what it must show>`, or with `(kiểm tay)` when the user will check it on the pull request;
   - nothing the request asks for is left without a line;
   - no line contradicts another, the goal or an acceptance command;
   - nothing it assumes about the code is false (a field, a screen, an endpoint, a file it names exists);
   - the work can be done on this machine (no production key or service missing from the context);
   - no open decision that changes what the user gets (a format, an audience, which screen) is left unanswered.

   Ask the user about every problem in one message, and fix the task with their answers.
2. **Plan one proof command per "Done when" line**: run from the repository root, it checks that line and exits non-zero while the feature is missing (an existing test, a test or script the developer will write, with its file named, or a short inline `node -e`). It starts and stops any server it needs itself, and uses no `$(…)` and no redirect to a file, which Agent Fleet refuses to run. `null` for a `(kiểm tay)` line.
3. **Call `check_task`** with the task and those `proofs`, and with `commit_title` in the repository's format. Agent Fleet checks the handover conditions and the services, and runs every proof on the target branch, where each must fail. It can take a few minutes; say so. Fix each gap with the user and call it again until `ready` is true. A proof marked `unwritten` is fine: its file is not there yet and the developer writes it. Read its file name once more, because a typo looks the same.

## 6. Confirm, then create

A created task is checked at once and runs as soon as a slot is free. That costs real agent runs and opens real pull requests, so show the plan first. Mark every task the user says is **not for now** (a later sprint, "chưa làm") with `hold: true`. A task that depends on a held task must be held too, or the daemon refuses it:

| # | Title | Type | Main repo | Workflow / goal-only | Acceptance command | Goal (short) | Why this tier |
|---|---|---|---|---|---|---|---|

- **Interactive:** ask once to create them all, or to adjust. Create only after a yes.
- **Running unattended:** create only if the caller explicitly asked you to. Otherwise return the table as a draft.

Then call `create_task` once per task, in dependency order, passing earlier task ids in `depends_on`, and the `checked` that `check_task` returned for it: the task then skips the supervisor and is queued at once. If you changed the description after the check, check it again first. For a grouped feature, create the parent first and pass its id as `parent` on every sub-task. Show the parent as its own row with its integration branch.

## 7. Report and follow

For each created task give: title, `taskId` (first 8 characters), workflow, and what happens next (the tool returns it).

Then say which tasks went to **Queued**: they are checked now, and run when ready. Say which are **On hold**: they wait until the user drags them to Queued in the Agent Fleet app (Tasks tab). Tasks the check finds unclear appear under **Needs you** with the reason; fix them with `update_task`. When the user asks to start, run or resume tasks, call `start_tasks` with their ids. Tasks that depend on each other go in one call. A Stopped task resumes from the step that stopped. Never start tasks the user did not ask for. Approving or rejecting happens only in the app.

When asked for status later, call `get_sweep_report` first. The daemon sweeps every few minutes (5 by default), and the sweep has already found the trouble:
- runs it stopped after 20 minutes without activity;
- tasks it put back in the backlog after a transient failure (each task is retried once);
- backlog tasks blocked by a dependency that failed, was rejected, or was closed because its pull request was merged or closed;
- tasks waiting for a person for more than 2 hours;
- pull requests open for more than 24 hours or with failing checks.

Say when the sweep ran. If it ran long ago, or never since the daemon started, say so and rely on the task list. Then use `list_tasks` (optionally by stage), and `get_task` for detail.

A task that ended early (its `stopKind` is set) has a `stop.md` in its task folder: what is met, what it spent, why, and the options. Read it before suggesting anything. Once running, a task is never stopped for a person: a stall or an exhausted budget opens a draft pull request with what is left (review that pull request); a blocker waits and retries every 15 minutes on its own. Only intake stops a task for the user (a service not ready, an acceptance command that cannot run), so make the environment and the proof right before creating the task. A stall usually means the goal or a criterion needs rewriting, not more rounds.

Lead with what needs a person:
- tasks waiting for approval, and tasks the sweep lists as waiting;
- goals "not met", with the checker's last feedback;
- failed tasks, with their reason. Say whether the sweep already retried one: a retried task that failed again needs a person;
- blocked tasks, and which failed task blocks them;
- pull requests with failing checks or open too long. A person fixes or merges them; this skill does not.

Then list what finished, with each task's pull request link (or the `fleet/` branch for repositories that land locally), and which PRs still wait for a person to merge.
