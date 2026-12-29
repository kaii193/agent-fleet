import type { ReviewReturns } from "@agent-fleet/shared";
import { parseCommand } from "./command-parts.ts";

// A review that sends work back for the same problem again shows that patching does not work: the
// second time a diagnosis looks for the root cause, the third time the task stops. Only findings
// outside the criteria count here: judgeProgress already handles a criterion that stays unmet.
export const DIAGNOSE_AT_RETURN = 2;
export const STOP_AT_RETURN = 3;
export const MAX_RERUN_COMMANDS = 5;
export const RERUN_TIMEOUT_MS = 2 * 60 * 1000;

const HEADING_PATTERN = /^##\s+(.+)$/;
const NOT_A_FINDING_PATTERN = /tiêu chí hoàn thành|cách người dùng|cần người|gợi ý|làm sau|follow[- ]?up|nits?\b|suggestions?/iu;
const FILE_PATTERN = /[\w@.+/\\()[\]-]*\w\.[A-Za-z]\w*(?=:\d+)/g;
// A finding quotes the rule it rests on by file and line too; documents are not where the bug is.
const DOCUMENT_PATTERN = /\.(?:md|mdx|txt|rst)$/i;
const GIT_COMMAND_PATTERN = /(?:^|[\s;&|("'/\\])(?:git|gh)(?:\.exe)?(?=["'\s]|$)/i;
const RERUN_PATTERN = /^\s*[-*]?\s*\**Chạy lại:?\**:?\s*`([^`]+)`/gimu;

function findingTextOf(report: string): string {
  let isFinding = true;
  return report
    .normalize("NFC")
    .split(/\r?\n/)
    .filter((line) => {
      const title = HEADING_PATTERN.exec(line)?.[1];
      if (title) isFinding = !NOT_A_FINDING_PATTERN.test(title);
      return isFinding;
    })
    .join("\n");
}

// Brackets can be part of a path (app/[id]/page.tsx) or stand around it ("(src/a.ts:3)", a link).
function pathOf(match: string): string {
  let path = match.split(/[\])][([]/).at(-1) ?? match;
  while (/^[([](?![^/]*[)\]])/.test(path)) path = path.slice(1);
  return path.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function placesBlockedIn(report: string): string[] {
  const files = findingTextOf(report).match(FILE_PATTERN) ?? [];
  return [...new Set(files.map(pathOf).filter((file) => !DOCUMENT_PATTERN.test(file)))];
}

export function rerunCommandsIn(report: string): string[] {
  return [...new Set([...findingTextOf(report).matchAll(RERUN_PATTERN)].flatMap((match) => (match[1] ? [match[1].trim()] : [])))];
}

// A report may name a file from the repository's root, from a package, or by its name alone.
function isSamePlace(one: string, other: string): boolean {
  return one === other || one.endsWith(`/${other}`) || other.endsWith(`/${one}`);
}

// Agent Fleet runs these itself, outside the rules its agents work under, so nothing that touches git
// or GitHub, or that does more than its words show, is run.
export function isSafeToRerun(command: string): boolean {
  const { parts, isOpaque } = parseCommand(command);
  return parts.length > 0 && !isOpaque && !GIT_COMMAND_PATTERN.test(command);
}

export function countReturn(earlier: ReviewReturns | null | undefined, report: string, commands: readonly string[], by: "qc" | "code"): ReviewReturns {
  const places = placesBlockedIn(report);
  const isSameProblem = earlier?.places.some((place) => places.some((other) => isSamePlace(place, other))) === true;
  return { count: isSameProblem ? earlier.count + 1 : 1, places, commands: [...new Set([...commands, ...rerunCommandsIn(report)])], isRerun: false, by, isDiagnosed: isSameProblem && earlier.isDiagnosed === true };
}
