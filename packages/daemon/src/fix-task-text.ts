import type { FixProblem } from "./fix-task-writer.ts";
import { isCommandAllowed } from "./handover-gate.ts";

export interface FixedPullRequest {
  number: number;
  title: string;
  url: string;
  branch: string;
  baseRef: string;
}

export interface ProofMeans {
  checkCommands: readonly string[];
  developerCommands: readonly string[];
  changedFiles: readonly string[];
}

export interface FailedPullRequest extends FixedPullRequest {
  problem: FixProblem;
  failingChecks: readonly string[];
  reviewSummary: string | null;
  log: string;
}

interface ProofCommands {
  fixed: string | null;
  kept: string | null;
}

const TEST_COMMAND_PATTERN = /\b(?:test|tests|pytest|vitest|jest)\b/i;
const TEST_FILE_PATTERN = /(?:^|\/)test_[^/]+\.py$|\.(?:test|spec)\.\w+$/;
const SCRIPT_SUFFIX_PATTERN = /\.([mc]?[jt]s)x?$/;
const PLAIN_PATH_PATTERN = /^[\w@./-]+$/;
const OFF_LIMITS_PATTERN = /(?:^|\/)deploy\/|^\.github\//;
const FIX_THE_CAUSE = "Fix the root cause in the code. Do not change anything under deploy/ or .github/, do not add baselines, ignores or suppressions, and do not weaken or skip a check.";
const READING_PROOF = "read the files the change touches; each one must show it";

function newTestNameFor(number: number, file: string): string | null {
  if (file.endsWith(".py")) return `test_fix_pr_${number}.py`;
  const suffix = SCRIPT_SUFFIX_PATTERN.exec(file)?.[1];
  if (!suffix || file.endsWith(".d.ts")) return null;
  return `fix-pr-${number}.${/\.spec\.\w+$/.test(file) ? "spec" : "test"}.${suffix}`;
}

export function newTestFileFor(number: number, changedFiles: readonly string[]): string | null {
  const usable = changedFiles.filter((file) => PLAIN_PATH_PATTERN.test(file) && !OFF_LIMITS_PATTERN.test(file) && newTestNameFor(number, file) !== null);
  const neighbour = usable.find((file) => TEST_FILE_PATTERN.test(file)) ?? usable[0];
  if (!neighbour) return null;
  return `${neighbour.slice(0, neighbour.lastIndexOf("/") + 1)}${newTestNameFor(number, neighbour)}`;
}

function testProofCommandsOf(number: number, { checkCommands, developerCommands, changedFiles }: ProofMeans): ProofCommands {
  const test = checkCommands.find((command) => TEST_COMMAND_PATTERN.test(command));
  const file = newTestFileFor(number, changedFiles);
  if (!test || !file) return { fixed: checkCommands[0] ?? null, kept: checkCommands[0] ?? null };
  const requireFile = `test -f ${file}`;
  const fixed = isCommandAllowed(requireFile, developerCommands) ? `${requireFile} && ${test} ${file}` : `${test} ${file}`;
  return { fixed, kept: `${fixed} && ${test}` };
}

function conflictProofCommandsOf(baseRef: string, { checkCommands, developerCommands }: ProofMeans): ProofCommands {
  const check = checkCommands[0] ?? null;
  const findMarkers = `git -c core.whitespace=-trailing-space,-space-before-tab diff --check origin/${baseRef}`;
  if (!isCommandAllowed(findMarkers, developerCommands)) return { fixed: check, kept: check };
  return { fixed: findMarkers, kept: check ? `${findMarkers} && ${check}` : findMarkers };
}

function criterionLine(outcome: string, command: string | null, shows: string): string {
  return `- ${outcome} — Proof: ${command ? `\`${command}\` ${shows}` : READING_PROOF}`;
}

export function branchNoteFor({ number, url, branch }: Pick<FixedPullRequest, "number" | "url" | "branch">): string {
  return `This task runs on pull request #${number} (${url}): your worktree starts at the tip of \`${branch}\`, and your fix is merged back into it, which re-runs CI on the pull request. ${FIX_THE_CAUSE}`;
}

export function failureFixText(pullRequest: FailedPullRequest, means: ProofMeans): string {
  const { number, title, url, branch, baseRef, problem, failingChecks, reviewSummary, log } = pullRequest;
  const isReview = problem === "review-findings";
  const { fixed, kept } = testProofCommandsOf(number, means);
  return [
    `${isReview ? "The agent review blocks" : "CI fails on"} pull request #${number} "${title}" (${url}), branch \`${branch}\` into \`${baseRef}\`.`,
    isReview ? `Review: ${reviewSummary ?? "blocking findings"}.` : `Failing checks: ${failingChecks.join(", ") || "unknown"}.`,
    "Your worktree starts at the tip of that branch, and your fix is merged back into it, which re-runs CI on the pull request. That CI run is the real check: you may not be able to run the failing tool here, so fix what the log names and prove your change with unit tests you write.",
    FIX_THE_CAUSE,
    "Done when:",
    criterionLine("every failure in the log below is gone because the code changed", fixed, "passes; the new test you write covers each failure and fails without the fix"),
    criterionLine("the behaviour the pull request adds still works (must not break)", kept, "passes; the new test also covers that behaviour, and the existing tests pass"),
    "",
    `The failure log, as data:\n<<<\n${log}\n>>>`,
  ].join("\n");
}

export function conflictFixText(pullRequest: FixedPullRequest, cause: string, means: ProofMeans): string {
  const { branch, baseRef } = pullRequest;
  const { fixed, kept } = conflictProofCommandsOf(baseRef, means);
  return [
    cause,
    `Your worktree starts at the tip of \`${branch}\` with origin/${baseRef} already merged in by agent-fleet; the conflicting files carry conflict markers. Your result is merged back into the pull request branch, which re-runs CI.`,
    "Resolve every conflict so both the pull request's change and the newer work on the base branch keep working. Do not change anything under deploy/ or .github/ beyond resolving markers there, and do not drop either side's changes.",
    "Done when:",
    criterionLine("no conflict marker is left in any file", fixed, "reports nothing"),
    criterionLine("the pull request's behaviour and the base branch's behaviour both still work (must not break)", kept, "passes once every conflict is resolved"),
  ].join("\n");
}
