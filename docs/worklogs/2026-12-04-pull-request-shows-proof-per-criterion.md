# The pull request opens with each acceptance criterion and the real output that proves it

**Status:** DONE, checked with fake agents. A real reviewer has not yet written the new section; the first real task to pass review will show it.

## Goal

The owner could not tell from a finished task whether the feature worked: "ko biết xong tính năng chưa AC đâu, proof dễ thấy đâu, ví dụ như hành trình chat thì tôi phải thấy được input output chứ". PR gofind-assistant#55 showed:
- no acceptance criteria;
- the gate output;
- a 30-line dump of every command the developer ran;
- the one user-facing criterion (the chat answer no longer carries the failure line) pushed to a manual check.

## Success criteria

- C1 The reviewer gets the task's criteria (from "Done when" / "Xong khi") and writes a `## Acceptance criteria` section. Each criterion gets a line marked `[x]`, `[ ]` or `[manual]`, a `Proof:` line naming the command or test, and the real output lines. For anything a user asks or sees, those lines are the exact input and the output, for example the question and the answer.
- C2 A review that leaves a criterion `[ ]`, or proves fewer criteria than the task has, is blocking even when it says clear.
- C3 The pull request opens with that section. The manual checks follow. The full gate output and the developer's commands are folded into `<details>`.
- C4 The developer and the acceptance commands print what they prove (for chat, each question and the answer or block), so the reviewer has real lines to quote.
- C5 Gates pass.

## Result

`node scripts/e2e/acceptance-check.ts`:
```
PASS the pull request opens with each acceptance criterion and the real output that proves it, then the manual checks as boxes, with the full check output folded away
PASS the reviewer is given the task's criteria and asked for each one's real output, with the exact input and output for what a user asks or sees
PASS a review that leaves a criterion unproven is blocking even when it says clear, and the task lands once every criterion has its proof
PASS criteria are read from a Vietnamese 'Xong khi' list and stop at the next heading
27/27 checks passed
```
C5:
- lint exit 0 · `Tests 136 passed (136)`;
- rescue-check 20/20 · recovery-check 25/25 · epic-check 25/25 · pr-review-check 31/31 · commit-identity-check 3/3 · restart-resume-check exit 0 · sweep-check exit 0.

## Decisions

- The section is written by the reviewer, not the developer: the reviewer is the independent reader, and must quote output Agent Fleet ran itself or a test run.
- A task with no "Done when" list keeps working as before: nothing is enforced, because there are no criteria to prove.
- `[manual]` is allowed only when no command on this machine can check the criterion, and such a criterion is also listed under the manual checks the PR Reviewer Worker waits on.

## Follow-up: readable criteria and proof (v0.1.47)

The owner: "ý là giờ tôi review ko quan sát được rõ ràng AC chính xác là gì và Proof ra sao toàn dòng lệnh". The first format still showed `[x]` lines with `Proof:` commands and code blocks.

The section is now `## Tiêu chí hoàn thành`, written in Vietnamese with no command lines except a last small one. Each criterion looks like this:
```
### 1. <criterion, word for word>
**Kết quả:** Đạt | Chưa đạt | Kiểm tay
**Đã thử:** <one plain sentence: what was tried, for which case>
**Thấy được:**
> Hỏi: … / Trả lời: …   (or Trước khi sửa / Sau khi sửa)
<sub>Lệnh: `…`</sub>
```
- `Chưa đạt`, or fewer results than criteria, makes the review blocking.
- The parsing moved to `packages/shared/src/acceptance-proof.ts`, so the app uses the same rules.
- The app's task detail now opens with "Tiêu chí hoàn thành": the reviewer's section, or the criteria marked "chưa có bằng chứng". The acceptance commands are folded under "Lệnh Agent Fleet tự chạy để kiểm".

Result: `node scripts/e2e/acceptance-check.ts` 27/27, including "the pull request opens with each criterion in plain words, its result, what was tried and what was seen…" · `Tests 136 passed (136)` · lint and typecheck clean. The app panel is type-checked, not clicked.

## Follow-up: no invented repository rules, tests from the criteria stay (v0.1.48)

Task `44c61aa8` routed all five questions right on the real path (`0/5 câu sai · 3 lần hỏi mỗi câu`), yet its review stayed blocking for five rounds:
- the planner wrote "quy tắc repo là test viết ở scratchpad", a rule no file in gf-assistant-server states;
- it then left the developer's test file out of scope, against the goal ("unit tests you write and keep in the repository");
- the reviewer enforced the plan with two added acceptance commands that fail while the test file exists.

Fix:
- The planner and the reviewer must quote any repository rule they rely on with its file and line; a rule they cannot quote does not exist.
- Tests written from the acceptance criteria stay in the repository, and no added check may forbid a file the goal asks for.
- On the live task, the two test-banning commands were removed with `update_task`, and the task went back through the readiness check.

Result: acceptance-check 27/27 (it now also checks both prompts carry the rule) · epic-check 25/25 · recovery-check 25/25 · lint and typecheck clean.

## Correction: nobody asked to keep tests in the repository (v0.1.49)

The owner: "làm gì có yêu cầu giữ unit test trong repo". They had said only that tests follow the AC and the proof, the code is fixed until they pass, and passing them is part of done. "Keep them in the repository" was my reading:
- I put it into v0.1.43;
- into the goal of task 44c61aa8;
- into gofind-method PR #29 (SKILL.md line 99);
- and into v0.1.48 as "tests stay in the repository".

That reading is what made the planner's scratchpad habit and the goal collide.

Now:
- The developer writes tests from the criteria and they must pass. Whether they stay is up to the task or a quoted repository rule. With neither, tests written only to check the work are deleted once they pass, which was the default before v0.1.43.
- The planner and the reviewer: a test file being there or not is never a finding and never a reason to block, unless the task or a quoted rule says so. The rule that repository rules must be quoted with file and line stays.
- Task `a69bbd2b` (PR #29) was reopened to remove the keep-tests line from the skill.
- Task `44c61aa8` was running, so its goal still says "keep in the repository". It is left running, and its pull request may carry the test file.

Result: acceptance-check 27/27 · lint and typecheck clean.

## Follow-up: the first real pull request (v0.1.50)

PR gofind-assistant#56 (task 44c61aa8) is the first one in the new format. All five criteria have "Đã thử" and "Thấy được", and the routing lines show question → chosen agent.

Two faults:
- The section ran on into the reviewer's `# Review: …` title and its first notes, because it stopped only at a `##` heading.
- The proof file repeated the whole section inside "What the developer ran".

Now the section stops at any `#` or `##` heading, and the proof file no longer copies it.

Result: acceptance-check 27/27 (the fake review now has a `# Review:` title after the section, and the PR body must neither carry it nor repeat the section) · `Tests 136 passed (136)` · lint and typecheck clean.
