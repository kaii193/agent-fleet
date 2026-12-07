# Agents clarify the task themselves, QC tests the feature, and nothing waits for a person

**Status:** PARTIAL. The flow, the prompts, the app, the pull request body and the PR worker are done, checked with fake agents and by four real-Claude e2e checks. Two things are not proven:
- A real model wrote `## Tiêu chí` and QC tested a library feature itself (see Result), but no real task has yet started an app, taken a screenshot and opened it. That is unproven until the first UI task runs.
- Screenshots depend on each repository's dev server starting on this machine. mvp has Playwright 1.56.1 and its browsers installed. The other repositories fall back to Edge headless (`--screenshot`), which cannot click or sign in.

## Goal

The owner asked (2026-12-07):
- "trao toàn quyền cho agent … ko cần đoạn need human nhưng phải clear task xong rồi implement đến khi nào xong";
- "AC và Proof rõ ràng theo ngôn ngữ tự nhiên thay vì các đoạn script: task UI thì phải screenshot, api thì có curl, hệ thống thì cũng phải chứng minh bằng script";
- "Reviewer/QC cũng phải là dạng kiểm tra tính năng cũng pass khi có các tiêu chí".

Decisions the owner made when asked:
- Screenshots stay in the Agent Fleet app. Nothing is pushed to GitHub.
- When a repository requires an issue and the task has none, Agent Fleet creates the issue itself.
- Work no agent can do (a key missing from .env, deploy/, .github/) does not stop the task. The rest is done, and the pull request lists that work under "Cần người làm".

What this change does not do:
- It does not upload images to GitHub.
- It does not change agent permissions.
- It does not update the gf-fleet-task skill in gofind-method.

## Success criteria

- C1 The supervisor only judges risk, the commit title and whether an issue is required. It never sends a task back, and acceptance commands are no longer run on the code before the change.
- C2 When an issue is required and the task names none, Agent Fleet creates one and appends `Refs #N`. If creating it fails, that becomes a "Cần người làm" item; the task never stops.
- C3 Every task is planned first, including in a workflow without a plan step and for feature parts. The only exception is the parent's final run on the whole integration branch.
- C4 The plan ends with three sections:
  - `## Tiêu chí`: plain-Vietnamese criteria, each saying how it will be shown (Ảnh chụp, curl or Script);
  - `## Decisions`;
  - `## Cần người làm`.
  
  The criteria are stored on the task (`task.criteria`). The work for a person goes to `task.personTodos`. `## Needs a person` and `## Acceptance commands` are gone.
- C5 The developer loops (default 8 rounds) until every criterion works, and saves real evidence in `<task>/proof/` with a `proof.md` index:
  - a screenshot it opened, taken with the repository's Playwright or Edge headless;
  - a curl request with its response;
  - a script with its output.
- C6 QC tests every criterion itself in the developer's worktree and saves its own evidence in `<task>/qc/`. It writes `Kết quả` (Đạt, Chưa đạt or Cần người làm), `Đã thử` and `Bằng chứng` per criterion. Any Chưa đạt is blocking. Cần người làm is not blocking.
- C7 The app's Tiêu chí panel shows QC's screenshots, and only images under `qc/` or `proof/` are read. The pull request shows the criteria with a note where each screenshot is, and lists "Cần người làm" as boxes that the PR Reviewer Worker waits on.
- C8 The Task Rescue Worker:
  - has no needs-person verdict. `person-part` lists the work for the person merging and resumes the task.
  - when it refuses a proposal, resumes the task as it is.
  - after three rescues, opens the work done so far as a pull request with what is left. It hands nothing to "Needs you".
- C9 Automatic stops never set `needsPerson`. The "Needs human" lane only shows tasks left from before this change.
- C10 Lint, typecheck, unit tests and the e2e suites pass.
- C11 (added after the owner asked why the PR worker looked stopped) In the PR Reviewer Worker, a manual check to do after merging no longer holds the merge, and the review agent starts a local server itself when a check needs one.

## Result

Gates:
```
$ pnpm -s lint        → oxlint --deny-warnings packages scripts (no output, exit 0)
$ pnpm -s typecheck   → shared, app, daemon, mcp: Done, 0 errors
$ pnpm -s test        → Test Files 14 passed (14) · Tests 137 passed (137)
```

e2e with fake agents (`node scripts/e2e/<check>.ts`):
```
acceptance-check: 30/30 checks passed
rescue-check:     20/20 checks passed
epic-check:       25/25 checks passed
recovery-check:   25/25 checks passed
pr-review-check:  31/31 checks passed
sweep-check, restart-resume-check: exit 0, no FAIL
```
These acceptance-check lines cover C1–C9:
```
PASS the supervisor only judges risk and the commit: a task whose command already passes before the change is not sent back, and nothing waits for a person
PASS when the repository requires an issue and the task names none, Agent Fleet creates one and links it instead of asking
PASS the developer is told … to prove each criterion with a screenshot, a curl call or a script saved in the task's proof folder
PASS the proof folder exists before every developer run that is asked to save evidence in it
PASS a task with criteria loops until each one is proven in proof.md, for up to 8 rounds
PASS the pull request opens with each criterion, its result, what was tried and the evidence, says where the screenshot is instead of embedding it, then lists what only a person can do as boxes
PASS the app gets QC's screenshot from the task folder as an image it can show, and only images under qc/ or proof/ are read
PASS QC is told to test every criterion itself (screenshot it opens, curl, script), save its own evidence, and write each result with that evidence
PASS QC leaving a criterion not met is blocking even when it says clear, and the task lands once every criterion works
PASS the planner's plain-language criteria, each with how it is shown, become the task's criteria that the developer proves and QC checks one by one
PASS a criterion QC marks Cần người làm does not block the task
PASS what no agent can do never stops the task: the agents do the rest and the pull request lists it for the person merging
PASS every task is planned first, even in a workflow without a plan step
PASS a step to do after merging does not hold the merge; it is passed on as a note, while a real check before merging still waits
```
The rescue-check lines for C8:
```
PASS work only a person can do is listed for the person merging and the task resumes instead of waiting
PASS a task rescued three times already is not handed to a person: the work done so far goes out with what is left listed for the person merging
PASS one with no work to open stays stopped, still without waiting for a person
```

e2e with real Claude (the `.mjs` checks):
- **review-loop-check** (exit 0): QC tested the feature itself in the developer's worktree. It imported calc.mjs, saw `divide(1,0)` throw a RangeError and ran `node --test` (3 pass, 0 fail). It saved this to `qc/output.txt`. The first run also showed that `proof/` did not exist when the developer wrote to it (`tee: … proof/node-test-round2.txt: No such file or directory`). Agent Fleet now creates the folder; see the proof-folder check above.
- **landing-check** (exit 0):
  - First run: opus's plan had a correct `## Tiêu chí` section, with each criterion ending in "Bằng chứng: Script …". But it made one criterion stricter than the task: "no export named add" became "no `add` anywhere in the repository". That clashed with CLAUDE.md, so the task stopped as `spec`.
  - Fix: the planner prompt now says a proof is never stricter than the task, and everything is shown in the worktree.
  - Second run: `T3 rename (high) -> done … merged`.
- **backlog-check** (exit 0): the vague task went through with no person (`vague task went through without asking a person: true`). T2 started planning at 02:14:03, the moment T1 was done.
- **issue-link-rule-check** (exit 0): the task with no issue was never sent back (`stage=done`). Its test repository has no GitHub remote, so creating the issue failed. The failure became a Cần người làm item: `Tạo một issue GitHub cho task này … (gh issue create failed: no git remotes found)`.

UI: a staged task (not a real agent run) rendered in the built app. The Tiêu chí panel showed QC's Edge-headless screenshot (640×360, read as a `data:image/png` URL), the curl block and the Cần người làm list. Screenshot: `scratchpad/shots/criteria-panel.png` in the session folder.

Pre-existing failures, unrelated to this change:
- `pnpm e2e` (Electron UI) fails in phase basic with `Timed out waiting for new run in list`. It fails the same way on master 9f2ede2, run with this change stashed.
- task-flow-check, goal-loop-check, team-binding-check and worktree-prep-check call `createTask` without `dependsOn` or `risk`. The daemon refuses that because of a schema this change did not touch.
- mcp-protocol-check needs a pipe argument and is not standalone.

The PR Reviewer Worker change came from the owner's question "sao thấy WORK PR dừng hoạt động rồi". The worker was running every 15 minutes, but all 6 open pull requests were needs-human. Two of them waited only on steps to do after merging: gf-assistant-server#56 ("Sau khi merge, restart container assistant") and gofind-method#31 ("After merge, reinstall the skill"). Two more needed a local server that the review agent was not allowed to start: #54 and #55. Now:
- steps to do after merging are a note for whoever deploys and do not hold the merge;
- the review agent starts the repository's local server itself for a check that needs one, and stops it afterwards.

## Deferred

- The first real task after installing this version is the proof of C4–C6 with a real model. Watch it: the plan has `## Tiêu chí`, `proof/` has screenshots, and QC's report embeds `qc/` images.
- The gf-fleet-task skill (gofind-method) still tells task authors that the goal must use allowed commands. It now only needs a 'Done when' list. Update it through an Agent Fleet task.
- `TaskHost.describeDevelopersFor` is no longer used by the supervisor prompt. It is still used elsewhere and was left alone.

## Follow-up (v0.1.56): the pull request says why it is not merged

The owner asked: "vậy cái vì sao ko merge thì cũng nên report lại chứ giờ nhìn dô k biết gì hết". Until now the reason a pull request was not merged was shown only in the Agent Fleet app.

**Change:** in merge mode, the PR Reviewer Worker keeps one comment on each pull request it owns, marked `<!-- agent-fleet-status -->`, in Vietnamese:
- why it is not merged (blocked, with the reason and any fix task; or needs a person, with the unticked checks);
- what the agent already checked;
- what to do after merging;
- the review summary.

The comment is edited when the status changes, never added again, and is updated to "Đã merge" after the worker merges. Nothing is written while CI or the review is still running, or in shadow mode.

**Result:** `node scripts/e2e/pr-review-check.ts` passed 33/33.
```
PASS in merge mode each pull request that is not merged gets one status comment saying why and who must act, updated when that changes, and none while CI only runs — ["#2: 1 write(s), last: ### Agent Fleet: Chưa merge: đang bị chặn.","#4: 2 write(s), last: ### Agent Fleet: Đã merge.","#5: 1 write(s), last: ### Agent Fleet: Chưa merge: đang bị chặn.","#7: 2 write(s), last: ### Agent Fleet: Đã merge."]
PASS an unchanged status is not written again — 6 -> 6
```
The real `gh api` calls (find the marked comment, then PATCH it or POST a new one) have not run against GitHub yet; the first real check after install is their proof. Lint, typecheck and unit tests (137/137) still pass, and acceptance-check passes 30/30.

## Follow-up (v0.1.57): test accounts the agents can sign in with

The owner gave test accounts (one each for Provider, Agent and Consumer) and asked how to provide them. Their values are only in gf-assistant-server's `.env`:
- `EVAL_PROVIDER_PHONE`, `EVAL_AGENT_PHONE`, `EVAL_CONSUMER_PHONE`, `EVAL_PASSWORD`;
- appended with the owner's go-ahead, without reading the file;
- `.env` is gitignored.

**Change:** a repository in `team.json` can list `testAccounts: [{ who, login, password }]`, where `login` and `password` are names of variables in `.env`.
- A value written in their place is refused ("must be the name of a variable in .env, not a value").
- The planner, developer, QC and the pull-request review agent get these names in their prompt. They are told to load the values in code the way the app loads its settings, never read `.env`, never print the values, and sign in through the product's real sign-in API.
- A case that needs one of these signed-in roles is then something the agents check themselves, not work for a person.

The local gofind-method `agent-fleet/team.json` now lists the three gf-assistant-server accounts by variable name. A daemon older than v0.1.57 ignores the key.

**Result:** acceptance-check passed 31/31, including:
```
PASS test accounts named in the team file reach the planner, the developer and QC by variable name only, with how to sign in, and a value written in place of a name is refused — true,true,true | … must be the name of a variable in .env …
```
pr-review-check 33/33, team-file-check exit 0, lint and typecheck clean, unit tests 137/137.

**Not proven yet:** that an agent finds go-find-api's sign-in endpoint and gets a token with these accounts. That needs `GOFIND_API_URL` in `.env` to point at the environment where the accounts exist, which the owner has not confirmed.

## Follow-up (v0.1.58): a run says Finished only when it has finished

The owner asked "sao task này hoài chưa xong" while the card showed "81 min · Finished: success", and then: "nếu đang làm phải show ra đúng trạng thái".

The cause: a Claude Code `result` event ends one turn, not the run. When the agent waits on a background command or the goal check, Claude Code wakes the same session again. Agent Fleet showed every `result` as "Finished: success".

**Change:**
- A `result` now shows as "Turn ended (success); still running: waiting for its background command or the next goal check".
- In the run log it reads "Turn ended: … so far. The run goes on while a background command or the goal check runs."
- Only when the process exits does the run's last activity become `Finished: <status>`.

**Result:** acceptance-check passed 32/32, including:
```
PASS a run shows Finished only once its process has exited; a turn that ends while it keeps working says so instead — Finished: succeeded
```
Unit tests 137/137 (run-activity test updated to the new label). Lint and typecheck clean.

## Follow-up (v0.1.59): prove each criterion with a quick check, run slow suites once

The owner: "chạy routing_eval mất thời gian quá tôi muốn sửa AC hay Proof thành gì đó gọn nhanh hơn". The developer of 0b87908c re-ran `routing_eval` (77 questions, one model call each, sequential), sometimes `--runs 3`, after each change.

**Change (prompts only):**
- **Planner:** the proof of one criterion is the smallest real check of its own case, three to five questions or requests run once. A whole eval suite, or any command over about 3 minutes, only proves the 'must not break' line, run once at the end.
- **Developer:** while working, run only the quick check of the criterion being changed. Run a whole suite or a slow command at most once at the end, because Agent Fleet runs the acceptance commands itself afterwards. Acceptance commands are run "once, at the end, not after every change".
- **QC:** test each criterion with its own cases, run once. Run a whole suite at most once, and not at all when Agent Fleet's own run of it is in the checks.

**Result:** acceptance-check passed 33/33, including:
```
PASS the planner, the developer and QC are told to prove each criterion with its own few cases run once, and to run a whole eval suite or a slow command only once at the end
```
Unit tests 137/137; lint and typecheck clean.

**Follow-up task:** making the evals themselves faster in gf-assistant-server (`--only` and parallel calls with retry on 429) is task 40341864, On hold.

## Follow-up (v0.1.60): stop a goal loop that repeats itself, and ignore model noise

The owner asked "vấn đề là vì sao dài lâu vậy chứ". Counting from the run logs:
- **0b87908c:** the feature worked early (signed-out 9/10, then 10/10). The goal check then failed 7 rounds in a row on the same gap, "AC2 is not shown: every eval run printed 'signed-in: skipped (EVAL_GOFIND_TOKEN not set)'". Each round re-ran `private_appointment_eval`, and a 49-minute recovery round followed: 66 + 49 minutes and about $11 for something no agent could do without a test account.
- **279733de:** 15 eval or test runs in its 95-minute dev run, part of it spent chasing a one-question difference (62 vs 63 out of 77) that is model noise. The reviewer then re-ran the same evals (19 minutes).

**Change:**
- **Repeated gap:** when the goal check names the same gap two rounds in a row, Agent Fleet stops the run. Rounds count as the same when most words of their reasons are shared (`isSameGoalFeedback`, Jaccard ≥ 0.55 on the first 400 characters of the reason). The run settles as goal not met and the task goes to its recovery: a diagnosis, then the Task Rescue Worker. It is never handed to a person.
- **Person-only work:** the rescuer's person-part verdict now also records a decision ("Leave this to the person merging and list it under Cần người làm; do not try it again: …"). The resumed goal then stops asking for it.
- **Model noise:** the developer and QC are told that a difference within the spread an eval reports across runs, or of one case in a suite of dozens, is model noise, not a regression.

**Result:**
- On the real 0b87908c rounds, the repeat rule gives `first, false, true, true, true, true, true`, so it would have stopped after round 3 instead of 7. Two pairs of different gaps give `false, false`.
- acceptance-check passed 35/35, including:
  ```
  PASS a goal check that names the same gap two rounds in a row stops the loop at once and hands the task to its recovery, not to a person — run=succeeded/not-met stage=failed diagnoses=1 stoppedByPerson=false
  PASS the developer and QC are told that a difference within an eval's own spread is model noise, not a regression
  ```
- rescue-check passed 20/20, with "work only a person can do is listed for the person merging, recorded as a decision so the goal stops asking for it". Unit tests 137/137; lint and typecheck clean.

## Follow-up (v0.1.61): the planner's decisions no longer fill the /goal text

Task 46df3da7 ("app/answers composes the loan schedule answer from monthly_payment") stopped three times before the developer did anything. Its planner had recorded 11 decisions (2524 characters). `withDecisions` put every decision into the `/goal` condition, under the heading "Decisions taken after the task stopped". Together with the criteria goal, that went past `/goal`'s 4000-character limit, so the loop never started. The owner's answer "Ok đồng ý giảm xuống đi" was recorded as one more decision.

There was a second bug: `stopIfGoalTooLong` measured `task.goal` (3980 characters), not the criteria goal that is actually sent.

**Change:**
- Only decisions taken after the task stopped, by a person or the Task Rescue Worker, go into the goal (`goalDecisionsOf`). The planner's decisions already shape the plan and its criteria, and the developer gets them in its instructions.
- `stopIfGoalTooLong` now measures the goal that is really sent.

**Result:** acceptance-check passed 36/36, including:
```
PASS the planner's decisions stay out of the /goal text, so many of them never push it past the limit; a person's or the rescuer's decision still goes in — 940 / 1065 characters
```
rescue-check 20/20, unit tests 137/137, lint and typecheck clean.

## Follow-up (v0.1.62): one task's checks no longer hold the others back; Dev done and Reviewing columns

The owner: "đang thấy chạy 1/3 thôi mà". Three tasks were queued and ready, and only the PR worker's run was running.

The cause: starting a task at its review step first runs its acceptance commands. At 13:01:33, Agent Fleet ran 279733de's `journey_eval --runs 3` itself. `startWaitingTasks` awaited each `pull()` in turn inside the scheduler chain, so while that eval ran (minutes) no other task could start. The task also still showed as backlog.

**Change:**
- **Scheduler:** each task start runs on its own (`pulling` set, counted against free slots), so a long check never holds back the others.
- **Stage while checking:** `startReview` marks the task `reviewing` with `isChecking: true` while Agent Fleet runs the gates and acceptance commands, and clears it before the review.
- **Board columns** (asked: "thêm 2 cột nữa cho rõ ràng đi InProgress -> Dev Done -> Reviewing kiểu vậy -> Done"): In progress (planning, developing, fix rounds) → **Dev done** (the developer finished and Agent Fleet is running its own checks) → **Reviewing** (QC, then the pull request opens) → Done.

**Result:** acceptance-check passed 37/37, including:
```
PASS while one task's acceptance commands run before its review, it is marked as being checked (the Dev done column) and another task still starts in a free slot — stage=reviewing neighbour started after 1419 ms, slow review started=true
```
The same check against the old scheduler fails: `FAIL … neighbour started after 1499 ms, slow review started=true`, so the neighbour only started after the slow check ended. rescue-check 20/20, recovery-check 25/25, restart-resume-check exit 0, unit tests 137/137, lint and typecheck clean. The new columns were checked by typecheck only; they were not seen in a screenshot.

## Follow-up (v0.1.63): steps a person follows to test each criterion

The owner: "giờ đã có Proof, máy test vậy thì user sẽ test thế nào có chưa". The pull request had only the machine's proof and the work for a person before merging.

**Change:**
- **QC writes `## Cách người dùng kiểm thử`** after `## Tiêu chí hoàn thành`, in plain Vietnamese with no commands. For each criterion:
  - `Ở đâu` (environment, screen, signed in or not);
  - `Vai` (role and test account, by role name only);
  - `Bước` (numbered steps; for a chat, the exact messages);
  - `Đúng`, `Sai`;
  - a `- [ ] Đã kiểm` box.
- **Pull request:** the section appears right after the criteria. It never holds the merge, because the PR worker only waits on `## Cần người làm` and manual-check sections.
- **App:** the Tiêu chí panel shows it folded under "Cách người dùng kiểm thử".

**Result:** acceptance-check passed 38/38, including:
```
PASS QC writes plain steps a person follows on the deployed app for each criterion, and the pull request shows them after the proof as boxes that never hold the merge — ## Tiêu chí hoàn thành | ## Cách người dùng kiểm thử | ## Cần người làm | …
```
Unit tests 137/137; lint and typecheck clean.

## Follow-up (v0.1.64): Agents and Workflows tabs

The owner asked how the Agents tab differs from Runs, then said "Nên gộp lại chứ" and "Tách Workflow với Agents ở Tab Teams ra mới đúng". Before this change:
- the Agents tab showed the agent setup plus a flat list of individual runs, which repeated the Runs tab;
- the Team tab mixed workflows, agents, shared skills and GitHub issue sources.

**Change:**
- **Agents:** the agent cards by role (Plans, Develops, Reviews), "Skills every agent uses", the agent setup (model, tools, limits, parallel slots) and storage. The duplicate run list is gone; runs stay in the Runs tab.
- **Workflows:** "How tasks flow" and "GitHub issues".
- The Team tab is gone.

**Result:** the built app, rendered over CDP against an isolated daemon:
```
tabs: ["tab-fleet:Runs","tab-tasks:Tasks","tab-prs:PRs","tab-workers:Workers","tab-agents:Agents","tab-workflows:Workflows"]
agents headings: ["Plans","Develops (one per repository)","Reviews","Skills every agent uses","Agent setup","Storage"]
workflows headings: ["How tasks flow","GitHub issues"]
```
Lint and typecheck clean. `scripts/e2e/run-e2e.mjs` still clicks `tab-agents`, which still exists; that suite already failed on master in phase basic before this change.

## Follow-up (v0.1.65): separate pools for task runs and worker runs; slot control on top

The owner: "Mất chỗ config số lượng slot chạy rồi, đảm bảo pool làm task và worker là riêng nhau nhé".

Two problems:
- The "Parallel" control was at the bottom of the new Agents tab, below the agent cards.
- `startQueuedRuns` let every run share `maxConcurrentRuns`, so a PR Reviewer Worker review took a task's slot, and the worker's own limit was capped at the task slots (`min(maxParallelReviews, maxConcurrentRuns)`).

**Change:**
- Task runs (supervise, plan, dev, review, diagnose) are limited by the task slots. Worker runs (`pr-review`) are limited only by the worker's "parallel reviews" setting. Neither takes the other's slots.
- The header's "slots in use" and "Running now … of N task slots" count task runs only.
- The slot control (now "Task slots") is at the top of the Agents tab, and says the PR Reviewer Worker has its own limit.

**Result:** pr-review-check passed 33/33, including:
```
PASS parallel reviews start up to the worker's own number at once, even with a single task slot: worker runs never use the task pool — running at once=3, started=3, task slots=1
```
Against the old scheduler: `FAIL … running at once=1, started=3, task slots=1`. acceptance-check 38/38, rescue-check 20/20, unit tests 137/137, lint and typecheck clean.

## Follow-up (v0.1.66): close fix tasks whose pull request is gone; let the rescuer replace a broken acceptance command

Two stuck tasks the owner showed:
- **30e0e2e6 "Resolve conflicts of PR #1436 with main":** I restarted it although mvp#1436 had already merged at 10:13. Once stopped, its summary told the owner to "check the PR and run the conflict fix again".
- **c5edcc35 "Chat parses answer widget v2 events with a zod schema":** its acceptance command `pnpm nx test go-find-web --testPathPatterns=answer-widgets` fails for any code, because vitest 4.1.9 rejects the flag with a CACError. QC passed all five criteria, and `--run answer-widgets` gives 12/12. The rescuer could only list it for a person.

**Change:**
- **Sweep:** a task fixing a pull request (`fixesPullRequest`) whose pull request is merged or closed is stopped if it is running, then closed as rejected with the reason "Không cần làm nữa: pull request … đã merge/đóng, nên không còn gì để sửa trên nó". It is never retried, rescued or handed to a person.
- **Rescuer:** a new `fix-command` verdict replaces an acceptance command that can never pass (unknown flag, typo, missing script, usage error) with one that checks the same thing. The task's acceptance commands are now in the rescuer's context. It may not add more than one command, and a failing test is not a broken command.
- c5edcc35's command was replaced by hand with `pnpm nx test go-find-web --run answer-widgets`, and the task resumed at review. Root cause, not fixed here: the gf-fleet-task skill's example uses `--testPathPatterns` for mvp.

**Result:**
- sweep-check: `PASS a task fixing a pull request that is already merged is closed by the sweep with that reason, while one whose pull request is still open is left alone — merged=rejected (Không cần làm nữa: …) open=on-hold`.
- rescue-check 21/21, including `PASS an acceptance command that can never pass (an unknown flag) is replaced by the rescuer with one that checks the same thing, and the task resumes`.
- acceptance-check 38/38, pr-review-check 33/33, unit tests 137/137, lint and typecheck clean.

## Follow-up (v0.1.67): a person's stop reads as a stop, not an error

The owner: "còn cái stop có vấn đề kìa". A task the owner stopped got a model-written summary: "Lượt chạy phát triển … đã bị dừng giữa chừng … bạn cần kiểm tra lại PR và chạy lại việc giải xung đột…". It read like an error to investigate.

**Change:** `stopByPerson` sets a fixed summary and no longer asks the model: "Bạn đã dừng task này; không có lỗi nào. Bấm Resume để chạy tiếp từ bước đang dừng (các bước trước giữ nguyên), Pass → Done để mở pull request với phần đã làm, hoặc Delete task nếu không cần nữa."

Also, the first sweep after v0.1.66 (run by hand) closed 30e0e2e6:
```
closed/retried: ["Resolve conflicts of PR #1436 with main: Không cần làm nữa: pull request https://github.com/Go-Find-VN/mvp/pull/1436 đã merge, nên không còn gì để sửa trên nó."]
30e0e2e6: rejected
```

**Result:**
- sweep-check: `PASS a task a person stopped says so plainly, with what Resume, Pass and Delete do, instead of a model's summary that reads like an error`.
- recovery-check 25/25, acceptance-check 38/38, restart-resume-check exit 0, unit tests 137/137, lint and typecheck clean.

## Follow-up (v0.1.68): tray, Restart daemon, Resume after usage limit

The owner asked:
- "thêm nút restart đi … thu nhỏ nữa, đóng thì vẫn thu nhỏ rồi và có thể đóng luôn daemon";
- then, "Tôi có gói credit mới mà vẫn chưa apply được kìa". Agent Fleet was paused until 18:11 by a usage limit (`pausedUntil` 2026-12-07T11:11Z, saved in state.json), and nothing could lift the pause early.

**Change:**
- **Close:** closing the window (X) hides it to the tray. The app keeps running and the daemon keeps working.
- **Tray menu:** Mở Agent Fleet · Khởi động lại daemon · Thoát (agent vẫn chạy) · Thoát và dừng daemon. Clicking the tray icon shows the window.
- **Single instance:** a second launch hands over to the running app and shows its window.
- **Agents tab:** a "↻ Khởi động lại daemon" button asks the daemon to shut down, waits for it, and reconnects. Running agents stop and their tasks resume from the same step.
- **Pause banner:** "Chạy lại ngay" calls the new `resumeAfterUsageLimit`, which clears the pause and pumps the queue. If the limit is still there, the next run reports it and the pause comes back.
- The tray icon ships as `resources/icon.png`.

**Result:** `node scripts/e2e/tray-check.mjs` (new; real Electron and an isolated daemon):
```
PASS the Restart daemon button in the Agents tab stops the daemon and the app reconnects to a new one — button=true shutdown logged=true listening lines 1 -> 2 status=daemon connected
PASS closing the window hides it to the tray; the app keeps running and stays connected — app exited=false page still there=true daemon listening=true
PASS opening the app again while it sits in the tray hands over to the running app instead of starting a second one — second instance exited 0, first app exited=false
3/3 checks passed
```
Not covered by a check: the tray menu items themselves (they need a click on the tray icon) and "Chạy lại ngay" (needs a real pause). Lint, typecheck clean; unit tests 137/137.

## Follow-up (v0.1.69): conflict tasks no longer wait on git's view of the merge

Reviewing the stopped tasks ("review tasks stopped đi"), two were stopped:
- **30e0e2e6:** closed correctly by the sweep (mvp#1436 merged); it can be deleted.
- **b075c952 "Resolve conflicts of PR #54 with dev":** the code was merged correctly and every check passed. But the goal check failed every round on one git index entry: the file was still "unmerged" until someone ran `git add`, and agents cannot run git. It was a dead loop.

**Change:**
- `mergeForResolution` stages the conflicted files (with their markers) right after the merge stops. Git then shows nothing unmerged; the merge stays in progress and Agent Fleet commits it at landing as before.
- The developer is told Agent Fleet staged the files and commits the merge itself, so git's view of the merge is never part of the proof.
- The planner of a conflict task is told no criterion may depend on git's view of the merge (staged, resolved, the index, a commit): the proof is no marker left and the repository's checks passing.

**Result:** acceptance-check passed 39/39, including:
```
PASS a conflict merge prepared for an agent leaves the markers in the files but nothing unmerged in git, since agents cannot run git to mark it resolved — conflicted=["shared.txt"] unmerged=""
```
recovery-check 25/25, pr-review-check 33/33, unit tests 137/137, lint and typecheck clean.

b075c952 was prepared before this change. Its code is right, so "Pass → Done" lets Agent Fleet commit the merge and push it to the pull request.

## Follow-up (v0.1.70): sections ignore heading-like lines inside code fences

While reviewing the current tasks: b075c952's QC review was clear with 4/4 criteria met, but Agent Fleet counted 3/4 and forced it to blocking. The evidence for criterion 3 was program output in a ``` fence that contained `## Gia hạn bị từ chối`. `PROOF_SECTION_PATTERN` ended the section at any `^#{1,2}\s` line, fenced or not.

**Change:**
- A fence-aware `sectionOf` (shared) reads `## Tiêu chí hoàn thành`, `## Cách người dùng kiểm thử` and `## Cần người làm`. Only lines outside ``` or ~~~ fences start or end a section.
- `criterionProofsOf` also skips fenced lines, so a `###` inside output is not a criterion.

**Result:**
- acceptance-check passed 40/40, including `PASS a heading-like line inside copied program output (a code fence) does not cut the proof section, so every criterion after it is still counted — null`.
- On b075c952's real review.md: `proofs read: [… → met, … → met, … → met, … → met]`, gap `null`, verdict `clear`.
- Unit tests 137/137; lint and typecheck clean.

## Follow-up (v0.1.71): conflict tasks finish their merge

The owner: "sao cứ lỗi này". b075c952 (Resolve conflicts of PR #54 with dev) kept stopping with "Phần gộp code đã xong và đúng, nhưng lần gộp chưa được chốt". The Task Rescue Worker opened it unfinished four times.

Two faults in Agent Fleet:
1. Every dev run of a conflict task called `mergeForResolution` again, including later rounds that reuse a worktree still mid-merge. Git refused ("you have not concluded your merge"), so each round failed at start.
2. `commitAll` committed only when `git status --porcelain` showed changes. With a merge in progress whose resolution equals the branch's own files, it made no commit. MERGE_HEAD stayed, the branch was not ahead, and landing had "no changes".

**Change:**
- `mergeForResolution` does nothing when a merge is already in progress, or when `origin/<base>` is already an ancestor of HEAD.
- `commitAll` also commits when a merge is in progress, which concludes it as a two-parent merge commit.

**Result:** acceptance-check passed 41/41, including:
```
PASS a later round on a worktree still mid-merge does not merge again, and landing ends the merge with a two-parent commit even when the resolution equals the branch's own file; an already merged base is not merged again — second=[] committed=true parents=2 stillMerging=false third=[]
```
recovery-check 25/25, pr-review-check 33/33, epic-check 25/25, unit tests 137/137, lint and typecheck clean.
