# "Needs you" holds only work a person must do

Date: 2026-12-28 · Status: DONE

## Goal

The PR Reviewer Worker merges a pull request whose only open point is old tests that the agent review confirmed, brings the base branch in when the fix was merged elsewhere, and writes a refused fix task again. The board shows what Agent Fleet is still working on outside "Needs you".

## Success criteria

- C1 Only old tests changed, each confirmed at the current commit, no blocking finding, CI green: merged.
- C2 One file not confirmed, or confirmed at an older commit: waits for a person.
- C3 A deleted test, changed CI or test config, a file an acceptance command runs, a fake outside the tests, or a manual criterion: waits for a person.
- C4 The review prompt calls a loosened test a blocking finding that must not be listed as confirmed.
- C5 CI fails and the fix task was closed as fixed elsewhere: the base branch goes into the pull request once, and it waits for CI.
- C6 A fix task stopped by a person, or CI failing again after that: a person is needed, as before.
- C7 Groups: "Waiting for merge" while CI or the review runs, "Waiting for fix" while a fix runs, "Needs you" when the review ended and left a file open.
- C8 No "Confirm setup is done" in those waiting states; a pull request with real setup keeps the button.
- C9 "Không có.", "Không", "None" and "N/A" are nobody's work. Real setup shows at once.
- C10 "Waiting for fix" has its own explanation and is not counted in "things need you".
- C11 A refused fix task is written again with the reasons, twice per commit at most, then one card is left.
- C12 A command for a test file that does not exist yet is not "already passing"; one that really passes still is refused.
- C13 Section 5.16 of the phase 3 design describes the merge rule.

## Decisions and trade-offs

- The merge rule sits in the PR Reviewer Worker. The reasons of the task do not change: the confirmation belongs to one commit, and only the review knows it.
- The rule reads the pull request's own diff at its head commit, once per commit, instead of only the list the opening task saved. A fix task lands on the same branch, so that list missed what it changed: QC saw a pull request merge after its fix task deleted an old test. A diff that cannot be read holds the merge.
- A pull request a person opened keeps the usual rules, whatever its fix task changed: no task vouches for it.
- An old test that an acceptance command runs waits for a person, and its label now says so. The command may pick it in any way a runner accepts (part of the name, no extension, a line, a pattern, a glob), not only by its full path: QC saw `vitest run <name>` merge on its own. A command for a whole suite or folder picks no file, or no changed test could ever merge.
- Only a path that is certainly a test file may be confirmed by the agent (`isTestFile`); the default is a person. Before, every file in a folder named `test` or `e2e` carried the label "existing test changed", which was harmless while every label held the merge. QC saw `test/jest-e2e.json`, `e2e/playwright.ci.config.ts` and a test renamed to `.bak` merge on their own. Snapshots, fixtures, setup files and helpers now have their own label, "test support file changed". A test renamed to another folder or another kind of name counts as deleted.
- The base branch goes in with a merge commit, one try per closed fix task. "Not on the base yet" and a failed push are tried again at every check and need a person until then.
- A fix task refused for a missing setting, or for a proof command this machine could not run, is not written again: no wording solves that.
- A refused fix task that is written again is about the problem the pull request has now, so what the task says about the pull request is written again too, not only its text. Before, a task made for failing CI and rewritten for a conflict kept `mergeBase: null`: its worktree had no conflict to resolve, and its developer cannot run git.
- In a repository without CI a confirmed old test still waits for a person: the rule asks for green CI, and there nothing ran the tests again.
- In a task over several repositories, the box of a changed test goes only on the pull request of its own repository. The review of another one cannot see the file, so it would never confirm it, or would confirm a file it did not read.
- A refused fix task whose pull request was merged is closed by the sweep, as before; a test holds that now.
- A refused task that used up its rewrites stays in "Waiting for fix" until the next check closes it, so there is never a second card.
- When no agent review will come (worker off, draft, skipped), old tests show to the person as before.
- A review that still blocks after the base went in goes to a person.
- A refused fix task is promised a rewrite only while the worker is on, in merge mode, covers the repository and does not skip the pull request (draft, `wip`, `do-not-merge`); otherwise its card is in "Decide or approve". The daemon and the board both check it: nothing recomputes the saved value once the worker is off. "Check now" with the worker off still writes the task again.
- A saved activity of an unknown kind made the whole activity log unreadable, so the two new kinds are in its schema.
- A QC report was read wrongly: a code block opened on the line of its label (``**Bằng chứng:** ``` ``) was not seen as open, so its end counted as a start. From there on Agent Fleet lost whole criteria and their files, and refused the criterion for real setup with "QC ghi Đạt nhưng không lưu tệp đầu ra nào" although the file was there. `code-fence.ts` in `packages/shared` now decides this for the QC report, the late-round review report and the task text.

## How to verify

```bash
pnpm exec vitest run packages/daemon/test/reviewed-test-change-merge.test.ts packages/daemon/test/fix-task-rewrite.test.ts packages/app/src/renderer/src/needs-you-only-real-work.test.ts packages/app/src/renderer/src/fix-pr-21.test.ts packages/daemon/test/auto-merge-setup.test.ts
node scripts/e2e/reviewed-test-change-check.ts
node scripts/e2e/needs-you-only-real-work-check.ts
```

The first argument of the last script is the folder for the screenshots.

## Result

```
New tests on the old code   41 failed | 32 passed (73)
New tests on the new code   73 passed (73); 93 passed (93) with the cases for what a fix task changed; 141 passed (141) with the ways a command picks a test; 180 passed (180) with the files an agent may confirm (31 of those cases failed before); 195 passed (195) with the rewrite for another problem, several repositories and no CI, and pull-request-body.test.ts
Reading a report            8 failed | 17 passed (25) without the new rule for a code block, 25 passed (25) with it
A rewrite nobody will do    fix-pr-21.test.ts and fix-task-rewrite.test.ts: 19 failed | 19 passed (38) before the change, 38 passed (38) with it
Types                       tsc clean in shared, app, daemon and mcp
reviewed-test-change-check.ts       41/41 checks passed
needs-you-only-real-work-check.ts   19/19 checks passed
review-stop-check 55/55 · pr-review-check 33/33 · fix-task-ready-check 64/64 · setup-gate-check 60/60
rescue-gave-up-check 37/37 · needs-you-card-check 77/77 · notification-check 56/56 · board-layout-check 77/77
dependency-chain-check 43/43 · rescue-check 21/21
```

The expectations changed with the rules in `fix-task-ready-check.ts` (three writes, not two), `rescue-gave-up-check.ts`, `setup-gate-daemon.ts` and `board-layout-check.mjs` (the new group), and `pull-request-reason-screens.ts`: its fully confirmed pull request would now be merged, so it runs in shadow mode and no longer expects a count of files on that card.

The tests with real git and real commands take 1 to 4 seconds each, and one passed vitest's 5 second limit while the whole suite ran (1088 of 1089 passed). Nothing hung: with twice as many busy threads as cores, `fix-task-rewrite.test.ts` and `reviewed-test-change-merge.test.ts` pass 32 of 32, the slowest in 49 seconds. Both files now allow 120 seconds for a test or hook, above the waits inside them.

## Not done / follow-ups

- A test config that is added, not changed, gets no label, as before.
- A command that hides its test behind a script name (`pnpm verify`, where `package.json` holds the file) or picks tests by their title is not seen as running that file: the names in the command are all Agent Fleet reads.
- Test settings inside `package.json`, `pyproject.toml`, `setup.cfg` or `vite.config.*` are not seen as test config, as before.
- Java, C# and PHP test names are not recognised, so a changed test of those languages waits for a person when it is in a test folder.
- The review agent in the scripts is fake. How well a real model spots a loosened test is not measured here.
- A pull request that already has GitHub auto-merge on when a fix task lands on it is merged by GitHub once CI passes, without this rule. This was so before; only the PR Reviewer Worker applies the rule.
