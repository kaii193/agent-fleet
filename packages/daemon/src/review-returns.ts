import type { ReviewReturns } from "@agent-fleet/shared";

// A review that sends work back for the same problem again shows that patching does not work: the
// second time a diagnosis looks for the root cause, the third time the task stops. Only findings
// outside the criteria count here: judgeProgress already handles a criterion that stays unmet.
export const DIAGNOSE_AT_RETURN = 2;
export const STOP_AT_RETURN = 3;

const HEADING_PATTERN = /^##\s+(.+)$/;
const NOT_A_FINDING_PATTERN = /tiêu chí hoàn thành|cách người dùng|cần người|gợi ý|làm sau|follow[- ]?up|nits?\b|suggestions?/iu;
const FILE_PATTERN = /[\w@.+/\\-]*\w\.[A-Za-z]\w*(?=:\d+)/g;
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

export function placesBlockedIn(report: string): string[] {
  const files = findingTextOf(report).match(FILE_PATTERN) ?? [];
  return [...new Set(files.map((file) => file.replaceAll("\\", "/").split("/").at(-1) ?? file))];
}

export function rerunCommandsIn(report: string): string[] {
  return [...new Set([...findingTextOf(report).matchAll(RERUN_PATTERN)].flatMap((match) => (match[1] ? [match[1].trim()] : [])))];
}

export function countReturn(earlier: ReviewReturns | null | undefined, report: string, commands: readonly string[]): ReviewReturns {
  const places = placesBlockedIn(report);
  const isSameProblem = earlier?.places.some((place) => places.includes(place)) === true;
  return { count: isSameProblem ? earlier.count + 1 : 1, places, commands: [...new Set([...commands, ...rerunCommandsIn(report)])], isRerun: false };
}
