import { createHash } from "node:crypto";
import type { LedgerRound } from "@agent-fleet/shared";

// A round is worth running only if it buys progress (a criterion newly met) or information (a
// failure never seen before). Judged from outside, from what the round left behind; never from
// what the agent says about it (docs/design/phase-3-finish-or-stop.md, 5.2 and 5.3).

const ERROR_LINE_PATTERN = /error|fail|exception|assert|expected|cannot|can't|unable|not found|denied|refused|invalid|traceback|panic/i;
const MAX_FINGERPRINT_LINES = 3;
const HEX_PATTERN = /\b[0-9a-f]{7,}\b/gi;
const PATH_PATTERN = /(?:[A-Za-z]:)?(?:[\\/][\w.@+-]+){2,}/g;
const NUMBER_PATTERN = /\d+(?:[.,:]\d+)*/g;
const SPACE_PATTERN = /\s+/g;
const DIFF_FILE_PATTERN = /^diff --git a\/(.+?) b\/(.+)$/gm;

export type ProgressKind = "progress" | "no-progress" | "oscillating";

export interface ProgressJudgement {
  kind: ProgressKind;
  // Rounds in a row, ending with the last one, that bought neither progress nor information.
  streak: number;
  reason: string;
}

function normalize(line: string): string {
  return line.replace(HEX_PATTERN, "<h>").replace(PATH_PATTERN, "<p>").replace(NUMBER_PATTERN, "<n>").replace(SPACE_PATTERN, " ").trim().toLowerCase();
}

// The command plus the first error lines of its output, with what changes from run to run (numbers,
// durations, ids, temporary paths) taken out, so the same failure reads the same every round.
export function fingerprintFailure(command: string, output: string): string {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const errorLines = lines.filter((line) => ERROR_LINE_PATTERN.test(line));
  const chosen = (errorLines.length > 0 ? errorLines : lines.slice(-2)).slice(0, MAX_FINGERPRINT_LINES).map(normalize);
  return `${command} :: ${chosen.join(" | ") || "(no output)"}`;
}

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function changedFilesOf(diff: string): string[] {
  const files = new Set<string>();
  for (const match of diff.matchAll(DIFF_FILE_PATTERN)) {
    if (match[2]) files.add(match[2]);
  }
  return [...files];
}

function sameHashes(left: Record<string, string>, right: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return keys.size > 0 && [...keys].every((key) => left[key] === right[key]);
}

function roundMadeProgress(earlier: readonly LedgerRound[], round: LedgerRound): { isProgress: boolean; isInformationOnly?: boolean; reason: string } {
  const previous = earlier.at(-1);
  if (!previous) return { isProgress: true, reason: "first round" };
  if (sameHashes(round.diffHash, previous.diffHash)) return { isProgress: false, reason: "the code did not change since the last round" };
  const metBefore = new Set(earlier.flatMap((candidate) => candidate.met));
  const newlyMet = round.met.filter((criterion) => !metBefore.has(criterion));
  if (newlyMet.length > 0) return { isProgress: true, reason: `newly met: ${newlyMet.join("; ")}` };
  const seen = new Set(earlier.flatMap((candidate) => candidate.failures));
  const newFailures = round.failures.filter((failure) => !seen.has(failure));
  const keepsEveryOldFailure = previous.failures.length > 0 && previous.failures.every((failure) => round.failures.includes(failure));
  if (newFailures.length > 0 && !keepsEveryOldFailure) return { isProgress: true, isInformationOnly: true, reason: `a failure not seen before: ${newFailures[0]}` };
  if (newFailures.length > 0) return { isProgress: false, reason: `new failures on top of the old ones (breakage, not progress): ${newFailures[0]}` };
  return { isProgress: false, reason: round.failures.length > 0 ? `the same failures again: ${round.failures[0]}` : "no criterion newly met" };
}

// The code changed this round, and changed back to what an earlier round had. Code that did not
// change at all is judged as no progress, not as going back and forth.
function oscillationOf(ledger: readonly LedgerRound[]): string | null {
  const last = ledger.at(-1);
  const previous = ledger.at(-2);
  if (!last || !previous || ledger.length < 3) return null;
  for (let index = 0; index <= ledger.length - 3; index++) {
    const earlier = ledger[index];
    if (!earlier) continue;
    const returned = Object.entries(last.diffHash).find(([repository, hash]) => previous.diffHash[repository] !== hash && earlier.diffHash[repository] === hash);
    if (returned && last.met.length <= earlier.met.length) return `${returned[0]} returned to the code of round ${earlier.round} without meeting more criteria`;
  }
  return null;
}

export function judgeProgress(ledger: readonly LedgerRound[]): ProgressJudgement {
  if (ledger.length === 0) return { kind: "progress", streak: 0, reason: "no round yet" };
  const oscillation = oscillationOf(ledger);
  let streak = 0;
  let reason = "";
  let wasInformationOnly = false;
  for (let index = 0; index < ledger.length; index++) {
    const round = ledger[index];
    if (!round) continue;
    const verdict = roundMadeProgress(ledger.slice(0, index), round);
    // A new failure counts as information once. A second round in a row that only finds new
    // failures, with no criterion met and no fewer failing checks, is an agent trying things at
    // random: each change breaks something else.
    const previous = ledger[index - 1];
    const isRandomWalk = verdict.isInformationOnly === true && wasInformationOnly && previous !== undefined && round.failures.length >= previous.failures.length;
    const isProgress = verdict.isProgress && !isRandomWalk;
    streak = isProgress ? 0 : streak + 1;
    reason = isRandomWalk ? `a second round in a row that only found new failures, with no criterion met and no fewer failing checks: ${verdict.reason.replace(/^a failure not seen before: /, "")}` : verdict.reason;
    wasInformationOnly = verdict.isInformationOnly === true;
  }
  if (oscillation) return { kind: "oscillating", streak, reason: oscillation };
  return { kind: streak === 0 ? "progress" : "no-progress", streak, reason };
}

// The round whose state is best to go back to: the most criteria met, the latest on a tie. With
// mustPass, only a round where each of those checks passed: going back to one where the check was
// already broken would keep the breakage.
export function bestRoundOf(ledger: readonly LedgerRound[], mustPass: readonly string[] = []): LedgerRound | null {
  let best: LedgerRound | null = null;
  for (const round of ledger) {
    if (Object.keys(round.snapshots).length === 0) continue;
    if (!mustPass.every((check) => round.passing.includes(check))) continue;
    if (!best || round.met.length >= best.met.length) best = round;
  }
  return best;
}

// A check of one repository, as the ledger names it: two repositories often run the same command,
// and one passing says nothing about the other.
export function checkName(repository: string, command: string): string {
  return `${repository}: ${command}`;
}

// A stable check (a gate Agent Fleet runs itself) that passed in an earlier round and fails now.
// A drop in what the verifier reports is not enough, because a model's judgement varies.
export function regressedChecks(ledger: readonly LedgerRound[]): string[] {
  const last = ledger.at(-1);
  if (!last || ledger.length < 2) return [];
  const passedBefore = new Set(ledger.slice(0, -1).flatMap((round) => round.passing));
  const failingNow = new Set(last.failures.map((failure) => failure.split(" :: ")[0] ?? failure));
  return [...failingNow].filter((command) => passedBefore.has(command));
}

const GLOB_SPECIALS = /[.+^${}()|[\]\\]/g;

export function globToRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index] ?? "";
    if (char === "*" && glob[index + 1] === "*") {
      const slash = glob[index + 2] === "/";
      pattern += slash ? "(?:.*/)?" : ".*";
      index += slash ? 2 : 1;
      continue;
    }
    if (char === "*") pattern += "[^/]*";
    else if (char === "?") pattern += "[^/]";
    else pattern += char.replace(GLOB_SPECIALS, "\\$&");
  }
  return new RegExp(`^${pattern}$`);
}

export function matchingPaths(files: readonly string[], globs: readonly string[]): string[] {
  const patterns = globs.map(globToRegExp);
  return files.filter((file) => patterns.some((pattern) => pattern.test(file.replaceAll("\\", "/"))));
}

const DEPENDENCY_FILES = ["**/package.json", "**/pnpm-lock.yaml", "**/package-lock.json", "**/yarn.lock", "**/requirements*.txt", "**/pyproject.toml", "**/poetry.lock", "**/uv.lock"];

export function changesDependencies(files: readonly string[]): boolean {
  return matchingPaths(files, DEPENDENCY_FILES).length > 0;
}
