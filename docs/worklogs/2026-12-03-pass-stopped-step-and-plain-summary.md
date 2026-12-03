# Pass a stopped step, and a plain summary of why a task stopped

**Status:** DONE in code and e2e. The UI has not been looked at in the running app yet; it ships in 0.1.2.

## Goal

1. A person can let a Stopped task move on: the stopped step counts as done and the task continues to its next step (review, then the pull request), instead of only being able to run the step again.
2. A Stopped task explains itself in one or two short Vietnamese sentences (what went wrong, what to do), written by the diagnosis agent that already reads the failure, so there is no extra agent run.

Not in scope: an MCP tool for Pass, and summaries for stops that have no diagnosis (a crashed run, a failed readiness check). Those keep the existing short text.

## Success criteria

- C1 `passTask` on a Stopped task moves it past its step without rerunning that step, and it ends in a pull request.
- C2 The pull request body lists each passed step with the reason it had stopped.
- C3 A diagnosis's `Summary:` line is stored on the task and shown on the card and in the detail view, with the full reason folded under "Technical details".
- C4 The check for C1 fails when the step is not skipped.
- C5 typecheck, lint, unit tests and the coordinator e2e checks pass.

## Changes

- Task gets `failureSummary` and `passedSteps` (state defaults: `null`, `[]`).
- `TaskCoordinator.passStoppedStep`: Plan → continue at Develop with the default repository order; Develop → the next repository batch, or the next step; Review (also during a fix round) → the next step; a stop while opening the pull request → tries the pull request again. Tasks that stopped before their workflow began have no step to pass and get an error that says to start them instead.
- The diagnosis prompt now ends with `Summary:`, `Needed:` and `Diagnosis:` lines. A new diagnosis, a crash, a stop by a person, Resume and the automatic retry all clear the old summary.
- The pull request body gets a "Steps a person passed without them succeeding" section and says to check them before merging.
- App: a **Pass this step** button next to **Resume** in the task detail, with a confirmation. The card shows the summary first; without a summary it shows the old Needed/cause text.
- MCP `get_task` returns `failureSummary`, and the task's status line prefers it.

## 0.1.3: a model summary for every stop, and a review summary

Two requests from the person: every stop must get a summary written by a model, and the reviewer must write one too.

- `plain-summary.ts` runs `claude -p --model haiku --tools ""` once per stop. It sends the stop reason, the task title and whether a person is needed. It returns one or two Vietnamese sentences, and suggests Pass when accepting the current result is reasonable.
- `TaskCoordinator.fillMissingSummaries` runs on every pump, outside the start chain. It summarizes Stopped tasks that have no summary, including tasks stopped before this version. A reason it has already tried is not tried again; a failure is reported to the daemon log. A summary from the diagnosis is still used first, so no model call is made then.
- The reviewer writes a `Summary:` line before the verdict. It is stored as `reviewSummary`, shown in the task detail, and shown on the card during a fix round ("Review asked for fixes: …").

The real summarizer on the stop reason of d312bf3f (4.2 s):
```
Task #1385 đã bị dừng vì bước kiểm tra xác nhận mục tiêu không đạt, không phải do code lỗi. Cần một người sửa lại cách yêu cầu bằng chứng: chỉ cần ghi tóm tắt và mã thoát của `pnpm nx test go-find-web` cùng toàn bộ output của file spec mới, thay vì dán toàn bộ output hơn 42.000 dòng. Hoặc có thể chấp nhận bằng chứng hiện có và bấm Pass để tiếp tục. Sau khi xử lý xong, hãy chạy lại task.
```

e2e, with a fake summarizer and a fake reviewer:
```
PASS a stop without a diagnosis summary gets one from the summarizing model — "Tóm tắt bằng model: Needs permission"
PASS the reviewer's plain summary is kept on the task — "Thay đổi ổn, không cần sửa."
14/14 checks passed
```
typecheck: all four packages Done. lint exit 0. Tests: 138 passed.

## 0.1.4: Pass goes straight to Done, and developers run only their own tests

Two decisions from the person:
- Pass means Done, not "carry on".
- Agents run only the tests for their own change. When no test covers it, they write a temporary test, run it, then delete it.

Changes:
- `passStoppedTask` skips every remaining step and opens the pull request at once, so the task lands in Done with no further agent run. The pull request has a "Passed by a person" section.
- The task waits in `developing` while the pull request is opened. A first version set `landing` before the pull request existed. `checkLandings` then saw a landing task with no open pull request, finished it, and removed its worktree, and the push failed with `spawn git ENOENT`. The e2e check below caught this.
- Developer prompts, both the first run and recovery runs, for every repository: verify with only the tests that cover the change, report the exit code and summary line, and use a temporary test when none exists.
- gofind-method `agent-fleet/team.json` (four dev agents) and the `gf-fleet-task` skill say the same thing. The skill tells goals to name the task's own tests and never to ask for a whole suite or its full output.

```
PASS Pass makes a stopped task Done with a pull request at once, without starting any agent — done landings=open devRuns=1->1
PASS Pass at Develop skips the Review step and goes straight to Done — done reviews=0
15/15 checks passed
epic-check 25/25 · restart-resume PASS · sweep exit 0 · typecheck 0 errors · lint 0 · Tests 138 passed
```

## Result

C1–C3 (`node scripts/e2e/recovery-check.ts`, real git, fake claude):
```
PASS a stopped task shows the diagnosis's plain summary — "Máy chưa bật database nên chưa chạy được kiểm tra; bật database rồi chạy lại."
PASS Pass moves a stopped task past its step to a pull request without rerunning the step — done landings=open devRuns=1->1
PASS the pull request lists the step a person passed and why — ## Steps a person passed without them succeeding
12/12 checks passed
```

C4, with the `progressPast` spread removed from `passStoppedStep`:
```
FAIL Pass moves a stopped task past its step to a pull request without rerunning the step — failed landings= devRuns=1->2
```

C5:
```
typecheck: 0 errors
lint 0
      Tests  138 passed (138)
epic-check: 25/25 checks passed
restart-resume-check: PASS a restart puts interrupted tasks back at their step without spending a retry
sweep-check: exit 0
recovery-check: 12/12 checks passed
```

## 0.1.8: developers prove their change with their own unit tests

Decision by the person: agents verify their work themselves with unit tests they write, and run only unit tests. They do not run the repository's existing test files, suites, or integration and end-to-end tests. As before, the tests they write are deleted once they pass, unless the task asks to keep one. Lint and type checks are not tests and are still allowed.

- Developer prompts, both the first run and recovery runs: write unit tests for exactly the behaviour changed, including edge and failure cases, and run only those. Mocking collaborators inside a unit test is allowed. Faking services to make an integration or live check look passed is not.
- gofind-method `agent-fleet/team.json` (four dev agents; the daemon reloaded it with no error) and the `gf-fleet-task` skill say the same. Goals ask for the developer's own unit tests and for an exit code plus summary line. They never ask for existing suites, real services, the full output, or a branch name.

Trade-off accepted: a change that breaks an existing test is caught by the pull request's CI, not by the agent.

Gates: typecheck 0 errors, lint exit 0, Tests 138 passed, recovery-check 18/18.
