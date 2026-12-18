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
