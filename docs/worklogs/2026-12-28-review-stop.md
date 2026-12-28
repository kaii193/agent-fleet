# Pull request reviews have a stopping point, and plain proof paths are read

Date: 2026-12-28 · Status: PARTIAL: C1 to C11 pass; the full gates run in Agent Fleet and on GitHub, not in this session

## Goal

From the third review round of a pull request only a severe finding holds the merge; the other Important findings go into one follow-up task. A QC proof file named in plain text on the `**Tệp:**` line counts when it exists.

## Success criteria

- C1 Rounds 1 and 2 with an Important finding block and make a fix task, as before.
- C2 Round 3 with only findings that are not severe merges, with exactly one follow-up task naming every finding, file and line, also when a person does the merge.
- C3 Round 3 with a severe finding, or an earlier one still not fixed, blocks.
- C4 When the follow-up task cannot be made, nothing is merged and a person is told why.
- C5 The prompt of round 3 holds the earlier reports and the severe list.
- C6 The app and the status comment name the round and the deferred findings.
- C7 The round survives a restart, and files of the older version still open.
- C8 A plain path on the `**Tệp:**` line counts only when the file exists.
- C9 Every criterion of the follow-up task has its Proof, and the task passes intake.
- C10 The QC prompt says how to write that line, with an example.
- C11 From round 3, failing CI, a conflict, an unconfirmed setup or a changed old test still holds the merge.

## Decisions and trade-offs

- A round is one more than the number of other commits a review blocked. Reviewing the same commit again never moves a pull request to the relaxed rules.
- A report that says clear and still has text under `## Important` blocks. Only an explicit "None" empties that section.
- From round 3 a clear report must hold both sections, `## Important` and `## Follow-up`, with nothing beside their findings. A number or bold text in the heading is fine. Otherwise the review has no verdict: the pull request is blocked with the reason until someone presses "Review again". No fix task is made, because there may be nothing to fix.
- The follow-up task is looked at once more right before each merge, and the decision is read again after it: a review can end while the merge of another pull request is on its way.
- The follow-up task is made On hold before the merge and goes through intake after it: before the merge its base branch does not hold the code, so intake would refuse it. The task carries the pull request's link, so a restart in between finds it again.
- Every pull request with a clear review and deferred findings gets the task, not only the one the worker is about to merge: a person or GitHub may merge it first. The task stays with that review; a later commit replaces it, and a blocked one removes it while it has not started. The app and the comment say "chuyển thành task" only when the task exists.
- Shadow mode promises to change nothing, so it makes no task and says there is none.
- A follow-up needs a file and line. Without them the pull request waits for a person.
- The new host methods of the reviewer are one optional group, so no existing test had to change. A host without them never merges a pull request that has follow-ups.
- A proof path with a `..` segment is refused in every form.

## How to verify

```bash
pnpm exec vitest run packages/shared/test/proof-plain-path.test.ts packages/daemon/test/qc-prompt-file-line.test.ts packages/daemon/test/late-review-rounds.test.ts packages/daemon/test/late-review-merge-window.test.ts
node scripts/e2e/review-stop-check.ts
```

The script takes about three minutes. Its first argument is the folder for the screenshot.

## Result

```
Before the change   proof-plain-path 6 failed (6) · qc-prompt-file-line 1 failed (1)
After the change    6 passed (6) · 1 passed (1) · late-review-rounds 13 passed (13) · late-review-merge-window 3 passed (3)
review-stop-check.ts        55/55 checks passed
pr-review-check.ts          33/33 checks passed, as before the change
fix-task-ready-check.ts     64/64 checks passed, as before the change
```

## Not done / follow-ups

- The review agent in the script is fake. How well a real model sorts findings into severe and follow-up is not measured here.
- When the pull request is merged before the check that follows its review, while the task cannot be made, or in shadow mode, the findings stay only in the report.
