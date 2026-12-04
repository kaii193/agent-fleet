# The Task Rescue Worker decides contradictions, a person can answer a stopped task, and goals fit /goal

**Status:** DONE. The answer box and the decisions list were type-checked; they were not clicked in the running app.

## Goal

Task `c27072a5` stopped with "Needs you: pick (a) or (b)". The person had nowhere to answer: Resume ran the same goal again. Reading the logs showed two bugs behind it:
- The rescuer had rewritten the goal to 4,192 characters with the evidence rules. Claude Code's `/goal` takes at most 4,000, so the next dev run ended at once with "Goal condition is limited to 4000 characters". The daemon reported it as "the /goal loop never started".
- That rewrite added requirements of its own: it chose an order for the aside line, which then contradicted the "landlord refuses renewal" criterion, and it asked for `git rev-parse` and the full test suite.

The person's decision: let the agent pick between the options itself and log it, instead of waiting for a person. This widens the earlier rule "the rescuer only changes how a goal is proven".

## Success criteria

- C1 A stop where the criteria contradict each other, or a product choice is needed, is decided by the rescuer: the decision is stored on the task, reaches the developer's `/goal`, the developer, the reviewer and the pull request, and the task resumes. A decision that brings a number or threshold the task does not have goes to a person.
- C2 Tasks handed to a person before this version are looked at once more.
- C3 A goal that, with the evidence rules and the decisions, is longer than 4,000 characters never starts a run. A new or edited task with such a goal is refused, and a running task stops at once and says how much to cut. A rescuer rewrite that would not fit is refused.
- C4 A person can answer a stopped task (app: "Answer and resume"; MCP: `answer_task`). The answer is stored as a decision and the task resumes.
- C5 Gates pass.

## Result

C1–C4 (`node scripts/e2e/rescue-check.ts`, with a fake writer):
```
PASS a task handed to a person under the old rules is looked at again, and a contradiction is decided, logged and resumed — stage=developing needsPerson=null decisions=[{"by":"rescue-worker","note":"Put the aside line right after the anchor and cut the next steps first; this overrides 'the aside line is lowest priority'.","reason":"Chọn (a): giữ đủ tiêu chí và giới hạn 500.","at":"2026-12-01T08:10:00.000Z"}]
PASS the decision reaches the developer's goal — 2 run(s) started
PASS a decision can shorten a goal that no longer fits, keeping its numbers — stage=developing goal=Unit tests you write pass: the block stays at most 500 tokens, the anchor is nev
PASS a decision that brings a new number is refused and handed to a person — needsPerson=Quyết định của worker đưa vào một ngưỡng hoặc con số mới mà task không có, nên cần người quyết. Worker đề xuất: Raise the block limit to at most 700 tokens.
PASS a rewritten goal too long for /goal is refused — needsPerson=Goal mới worker viết dài quá giới hạn 4000 ký tự của /goal, nên worker không tự sửa. Lý do worker muốn sửa: Viết lại.
PASS a person's answer is recorded and the task resumes — stage=backlog decisions=[{"by":"person","note":"Dùng embedding giả trong test; bỏ phần chạy với key thật.","reason":null,"at":"2026-12-01T08:10:00.000Z"}]
PASS a goal longer than /goal accepts stops at once with what to shorten, instead of a run that never starts — stage=failed reason=The goal is too long for /goal: 4445 characters with agent-fleet's evidence rules and the decisions, and /goal accepts a
PASS a new task whose goal will not fit /goal is refused with the limit — Goals are limited to 3286 characters, because Claude Code's /goal takes at most 4000 and agent-fleet adds its evidence rules; this one has 3500
16/16 checks passed
```
The eight checks from the first version still pass in the same run.

C5:
- typecheck exit 0 · lint exit 0 · `Tests 138 passed (138)`;
- recovery-check 25/25 · epic-check 25/25 · restart-resume-check 4 PASS · sweep-check exit 0 · team-file-check ok;
- pr-review-check failed two different checks on the first two runs, then passed 31/31. The flakiness was already there, and this change touched only that file's activity-kind list.

`restart-resume-check` failed at first because its seeded tasks had no `decisions`. Real state is parsed with a default of `[]`; the fixture now sets it.

## First live decision (v0.1.35)

On `c27072a5` the real writer picked option (a), the one the diagnosis recommended: "Put the aside line right after the anchor, before the next steps, and cut next steps from the end first … Run test_renewal_refused_question_* at the real limit of 500". It did not shorten the 3,478-character goal, so the length guard refused the decision and handed the task to a person. v0.1.36 tells the writer the exact room left next to a decision and that it must shorten the goal when the current one does not fit, and makes the rescuer look at such tasks once more (state version 3).

## v0.1.37: one retry with the refusal

Live on v0.1.36 the writer again decided (a) without shortening the goal, so the guard refused it; by hand it had shortened it twice. A stricter prompt is not enough, so a guard refusal now goes back to the writer once, with its own answer and the reason, and only a second refusal hands the task to a person. State version 4 makes the rescuer look at `c27072a5` again.

```
PASS a refused answer is sent back to the writer once with the reason, and the fixed answer is taken — asked 2 time(s), stage=developing
17/17 checks passed
```
typecheck exit 0 · lint exit 0.

## Follow-ups

- The real writer (Sonnet) has not decided a live task yet. `c27072a5` is the first one; read its decision in the Workers tab.
- Tried the v0.1.36 writer by hand on `c27072a5` twice: both times `decide`, option (a), new goal 3,829 characters with the decision (limit 4,000), every threshold kept, no new number. Sonnet still carried over two parts the earlier rewrite had added: `git rev-parse` and the full pytest summary. The evidence rules tell the checker to judge parts needing git by reading the code, so they cannot alone fail the goal; a stronger writer model would follow the "replace evidence the developer can never produce" rule better.
- The 4,000-character limit was taken from Claude Code's own error text. If Claude Code changes it, `GOAL_CONDITION_LIMIT` in `goal-text.ts` must follow.
