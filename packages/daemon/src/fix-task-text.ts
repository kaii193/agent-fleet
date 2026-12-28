import type { FollowUpFinding } from "@agent-fleet/shared";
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
  repositoryFiles: readonly string[];
}

export interface FailedPullRequest extends FixedPullRequest {
  problem: Exclude<FixProblem, "conflict">;
  failingChecks: readonly string[];
  reviewSummary: string | null;
  log: string;
}

export interface ReviewedPullRequest extends FixedPullRequest {
  round: number;
  followUps: readonly FollowUpFinding[];
}

interface ProofCommands {
  fixed: string | null;
  kept: string | null;
}

interface NewTest {
  runNewTest: string;
  runTests: string;
}

type TestLanguage = "python" | "script";

const TEST_COMMAND_PATTERN = /\b(?:test|tests|pytest|vitest|jest)\b/i;
const TEST_FILE_PATTERN = /(?:^|\/)test_[^/]+\.py$|\.(?:test|spec)\.\w+$/;
const SCRIPT_SUFFIX_PATTERN = /\.([mc]?[jt]s)x?$/;
const PYTHON_RUNNER_PATTERN = /\b(?:pytest|python[\d.]*|tox|nox)\b/i;
const SCRIPT_RUNNER_PATTERN = /\b(?:vitest|jest|mocha|node|npm|npx|pnpm|yarn|bun)\b/i;
const PLAIN_PATH_PATTERN = /^[\w@./-]+$/;
const OFF_LIMITS_PATTERN = /(?:^|\/)deploy\/|^\.github\//;
const LEFT_OUT = "[…]";
const FIX_THE_CAUSE = "Fix the root cause in the code. Do not change anything under deploy/ or .github/, do not add baselines, ignores or suppressions, and do not weaken or skip a check.";
const READING_PROOF = "read the files the change touches; each one must show it";

function languageOfRunner(command: string): TestLanguage | null {
  if (PYTHON_RUNNER_PATTERN.test(command)) return "python";
  return SCRIPT_RUNNER_PATTERN.test(command) ? "script" : null;
}

function languageOfFile(file: string): TestLanguage | null {
  if (file.endsWith(".py")) return "python";
  return SCRIPT_SUFFIX_PATTERN.test(file) && !file.endsWith(".d.ts") ? "script" : null;
}

function newTestNameFor(id: string, neighbour: string): string {
  if (languageOfFile(neighbour) === "python") return `test_fix_pr_${id.replace("-", "_")}.py`;
  return `fix-pr-${id}.${/\.spec\.\w+$/.test(neighbour) ? "spec" : "test"}.${SCRIPT_SUFFIX_PATTERN.exec(neighbour)?.[1]}`;
}

function sharedFolderCount(left: string, right: string): number {
  const folders = right.split("/").slice(0, -1);
  const differs = left.split("/").slice(0, -1).findIndex((folder, index) => folder !== folders[index]);
  return differs === -1 ? left.split("/").length - 1 : differs;
}

function closestTo(changedFiles: readonly string[], tests: readonly string[]): string | undefined {
  const closeness = (test: string) => Math.max(0, ...changedFiles.map((file) => sharedFolderCount(test, file)));
  return tests.reduce<string | undefined>((best, test) => (best === undefined || closeness(test) > closeness(best) ? test : best), undefined);
}

export function newTestFileFor(number: number, { changedFiles, repositoryFiles }: Pick<ProofMeans, "changedFiles" | "repositoryFiles">, testCommand: string): string | null {
  const language = languageOfRunner(testCommand);
  const isUsable = (file: string) => PLAIN_PATH_PATTERN.test(file) && !OFF_LIMITS_PATTERN.test(file) && languageOfFile(file) !== null && (language === null || languageOfFile(file) === language);
  const isUsableTest = (file: string) => TEST_FILE_PATTERN.test(file) && isUsable(file);
  const neighbour = changedFiles.find(isUsableTest) ?? changedFiles.find(isUsable) ?? closestTo(changedFiles, repositoryFiles.filter(isUsableTest));
  if (!neighbour) return null;
  const folder = neighbour.slice(0, neighbour.lastIndexOf("/") + 1);
  const taken = new Set([...changedFiles, ...repositoryFiles]);
  let attempt = 1;
  const pathOfAttempt = () => `${folder}${newTestNameFor(attempt === 1 ? `${number}` : `${number}-${attempt}`, neighbour)}`;
  while (taken.has(pathOfAttempt())) attempt += 1;
  return pathOfAttempt();
}

function newTestOf(number: number, means: ProofMeans): NewTest | null {
  for (const runTests of means.checkCommands.filter((command) => TEST_COMMAND_PATTERN.test(command))) {
    const file = newTestFileFor(number, means, runTests);
    if (!file) continue;
    const requireFile = `test -f ${file}`;
    const canRequireFile = isCommandAllowed(requireFile, means.developerCommands);
    return { runTests, runNewTest: canRequireFile ? `${requireFile} && ${runTests} ${file}` : `${runTests} ${file}` };
  }
  return null;
}

function testProofCommandsOf(number: number, means: ProofMeans): ProofCommands {
  const newTest = newTestOf(number, means);
  if (!newTest) return { fixed: means.checkCommands[0] ?? null, kept: means.checkCommands[0] ?? null };
  return { fixed: newTest.runNewTest, kept: `${newTest.runNewTest} && ${newTest.runTests}` };
}

function conflictProofCommandsOf(number: number, baseRef: string, means: ProofMeans): ProofCommands {
  const newTest = newTestOf(number, means);
  const check = newTest?.runTests ?? means.checkCommands[0];
  const findMarkers = `git -c core.whitespace=-trailing-space,-space-before-tab diff --check origin/${baseRef}`;
  const markers = isCommandAllowed(findMarkers, means.developerCommands) ? [findMarkers] : [];
  const resolved = [...markers, ...(newTest ? [newTest.runNewTest] : [])];
  const checks = check ? [check] : [];
  return { fixed: (resolved.length > 0 ? resolved : checks).join(" && ") || null, kept: [...resolved, ...checks].join(" && ") || null };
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
  const { number, branch, baseRef } = pullRequest;
  const { fixed, kept } = conflictProofCommandsOf(number, baseRef, means);
  return [
    cause,
    `Your worktree starts at the tip of \`${branch}\` with origin/${baseRef} already merged in by agent-fleet; the conflicting files carry conflict markers. Your result is merged back into the pull request branch, which re-runs CI.`,
    "Resolve every conflict so both the pull request's change and the newer work on the base branch keep working. Do not change anything under deploy/ or .github/ beyond resolving markers there, and do not drop either side's changes.",
    "Done when:",
    criterionLine("every conflict is resolved: no conflict marker is left in any file, and a file one side changed and the other deleted is kept or removed on purpose", fixed, "passes; the test in it checks each file that was in conflict"),
    criterionLine("the pull request's behaviour and the base branch's behaviour both still work (must not break)", kept, "passes; the test in it covers what each side changed, and the existing tests pass"),
  ].join("\n");
}

function placedTitleOf({ title, locations }: FollowUpFinding): string {
  if (locations.length === 0) throw new Error(`lỗi "${title}" trong báo cáo review không ghi file và dòng`);
  return `${title} (${locations.join(", ")})`;
}

// Its worktree starts from the base branch after the merge, so the new test it names is missing
// there and its proof fails until the work is done.
export function followUpTaskText(pullRequest: ReviewedPullRequest, means: ProofMeans, maxLength: number): string {
  const { number, title, url, baseRef, round, followUps } = pullRequest;
  const newTest = newTestOf(number, means);
  const fixed = newTest?.runNewTest ?? null;
  const kept = newTest ? `${newTest.runNewTest} && ${newTest.runTests}` : null;
  const placed = followUps.map(placedTitleOf);
  const essentials = [
    `Review round ${round} of pull request #${number} "${title}" (${url}) found ${followUps.length} problem(s) that did not hold its merge into \`${baseRef}\`. That pull request is merged; fix them here.`,
    FIX_THE_CAUSE,
    "Done when:",
    ...placed.map((finding) => criterionLine(`${finding} no longer happens`, fixed, "passes; the new test you write covers this finding and fails without the fix")),
    criterionLine("the behaviour the pull request added still works (must not break)", kept, "passes; the new test also covers that behaviour, and the existing tests pass"),
  ].join("\n");
  const details = followUps.map(({ detail }, index) => `### ${index + 1}. ${placed[index]}\n${detail}`).join("\n\n");
  const [open, close] = ["\n\nThe findings, as data:\n<<<\n", "\n>>>"];
  const room = maxLength - essentials.length - open.length - close.length;
  if (essentials.length > maxLength) throw new Error(`${followUps.length} lỗi quá dài để ghi đủ vào một task (tối đa ${maxLength} ký tự)`);
  if (details.length <= room) return `${essentials}${open}${details}${close}`;
  return room > LEFT_OUT.length ? `${essentials}${open}${details.slice(0, room - LEFT_OUT.length)}${LEFT_OUT}${close}` : essentials;
}
