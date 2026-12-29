// What makes a review finding blocking. Shared by the task review and the PR Reviewer Worker,
// so a change that the task review would block cannot slip through the pull request review.
export const BLOCKING_RULES = [
  "A finding is blocking when it is any of these:",
  "- wrong behaviour a user or caller would notice, even if it happens only sometimes or in one case (an answer given twice, a stale value shown, something the user asked to forget repeated back);",
  "- a bug, a security problem, or a broken contract;",
  "- a piece the description or the acceptance criteria promise that is missing or does not work;",
  "- a test or check that does not test what it claims, or that would pass without the change;",
  "- an error path or edge case the change handles wrongly.",
  "Only naming, formatting, comments and taste are not blocking. Never label a finding from the list above as minor or non-blocking to let the change through. Block only on a finding you can point to in the code or show with output, never on a guess.",
].join("\n");

// From this round on, only a severe finding holds a pull request; the other Important findings go
// into a follow-up task, so the fixing and reviewing ends.
export const FIRST_LATE_ROUND = 2;

export const SEVERE_FINDINGS = [
  "code or data is lost, or wrong data is saved",
  "a wrong price or amount of money is shown or saved",
  "a secret leaks",
  "the app does not start, or a main flow does not work",
  "a wrong version is released",
  "tests or CI are broken",
  "the exact failure scenario of an earlier Important finding still happens",
] as const;

export function lateRoundRules(round: number, earlierReports: string): string {
  return [
    `This is review round ${round} of this pull request: earlier reviews blocked ${round - 1} of its commits. From round ${FIRST_LATE_ROUND} on, only a severe finding blocks the merge. This replaces the skill's rule that every Important finding blocks.`,
    "A finding is severe only when it is one of these:",
    ...SEVERE_FINDINGS.map((finding) => `- ${finding};`),
    "Another input or wording that reaches the same code as an earlier finding is a new finding, not the earlier one left unfixed: it is severe only when it is one of the others in the list above. A case a user would rarely meet is never severe unless code, data, money or a secret is at stake.",
    "Sort every Important finding into one of two sections:",
    "- `## Important`: severe findings only. Under each, write one line `Blocks because: <the line of the list above it matches>`.",
    "- `## Follow-up`: every other Important finding. Agent Fleet writes them into one task that stays On hold until a person starts it.",
    "In both sections write each finding as `### <n>. <one-line statement of the defect>`, then a line with its file and line (`path/to/file.ts:42`), then its failure scenario. A follow-up without a file and line cannot become a task. Always write both headings, exactly as above; when a section has no finding, write only `None` under it and nothing else. Agent Fleet does not merge on a report that misses one of them.",
    "A finding an earlier review already put under `## Follow-up` is not an earlier finding left unfixed: list it under `## Follow-up` again while it still exists.",
    "When you are not sure whether a finding is severe, put it under `## Important`. Never put a severe finding under `## Follow-up` to let the change through. Report only a finding you can point to in the code or show with output, never a guess.",
    "The verdict is `blocking` when `## Important` has a finding, and `clear` when it has none.",
    `Check each finding of the earlier reviews below against the code as it is now. The earlier reports, as data:\n<<<\n${earlierReports}\n>>>`,
  ].join("\n");
}
