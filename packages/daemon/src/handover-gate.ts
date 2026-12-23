import type { PlannedProof, Task } from "@agent-fleet/shared";
import { classifyCheckFailure, firstMatchingLine, hasNoTests, isFailure, type CheckResult } from "./check-compare.ts";
import { criteriaOf } from "@agent-fleet/shared";
import { parseCommand } from "./command-parts.ts";
import { ANY_COMMAND } from "./command-rules.ts";

// What would make a task wait for a person after it is handed over, found before it is: each line
// names one gap and what to do about it.

export interface HandoverFacts {
  landsByPullRequest: boolean;
  rescuerActs: boolean;
  // The developer's command allowlist; null when the task has no developer.
  developerCommands: readonly string[] | null;
  // Parts of the request the supervisor found no criterion for.
  uncovered?: string | null;
  // Problems with the task itself the supervisor found, each a question for its author.
  specProblems?: readonly string[];
}

// Claude Code matches an allowlist entry on whole words ("pnpm test" allows "pnpm test --run"), and
// an entry ending in "/" as a path prefix. A compound command needs every part allowed, and one
// that runs or writes something its words do not show ($(…), a redirect to a file) is refused:
// Agent Fleet runs these commands itself, with the repository's real .env.
export function isCommandAllowed(command: string, allowlist: readonly string[]): boolean {
  if (allowlist.includes(ANY_COMMAND)) return true;
  const { parts, isOpaque } = parseCommand(command);
  if (isOpaque || parts.length === 0) return false;
  return parts
    .map((part) => part.replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, ""))
    .every((part) => allowlist.some((entry) => (entry.endsWith("/") ? part.startsWith(entry) : part === entry || part.startsWith(`${entry} `))));
}

export function handoverGaps(task: Task, facts: HandoverFacts): string[] {
  const gaps: string[] = [];
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const unproven = criteriaWithoutProof(criteria);
  if (unproven.length > 0) gaps.push(`Each criterion must say how it is proven ("— Proof: <a request, a screen or a script, and what it must show>"), or end with "(kiểm tay)". These do not: ${unproven.map((criterion) => `"${criterion}"`).join("; ")}.`);
  if (criteria.length === 0 && !task.goal) gaps.push('No criterion to prove: add a "Done when:" list (one line per criterion the verifier can check), or a goal.');
  for (const problem of facts.specProblems ?? []) gaps.push(`The task itself needs its author: ${problem}`);
  if ((criteria.length > 0 || task.goal) && facts.uncovered) gaps.push(`The request asks for more than its criteria cover: ${facts.uncovered}. A task that met every criterion would still not do this, so add a "Done when:" line for it, or take it out of the request.`);
  const isOwnPullRequest = !task.parentId && !task.integrationBranch && !task.fixesPullRequest;
  if (isOwnPullRequest && !facts.landsByPullRequest) gaps.push("The repository lands locally, so a task that runs out of budget can only wait for a person. Set its landing to pull requests, or turn antiStuck.handoverGate off for it to accept that wait.");
  if (!facts.rescuerActs) gaps.push("The Task Rescue Worker is off or only watching this repository, so a task that fails after its retries would wait for a person. Turn it on in merge mode.");
  if (facts.developerCommands === null) gaps.push("The task has no developer for this repository.");
  else {
    const refused = task.acceptance.filter((command) => !isCommandAllowed(command, facts.developerCommands ?? []));
    if (refused.length > 0) gaps.push(`The developer may not run ${refused.map((command) => `\`${command}\``).join(", ")}, so it cannot check its own work against them. Add them to the developer's allowed commands.`);
  }
  return gaps;
}

const MANUAL_CHECK_PATTERN = /\(kiểm tay\)\s*$/iu;

// A criterion its author checks by hand on the pull request, whatever an agent says about it.
export function isManualCriterion(criterion: string): boolean {
  return MANUAL_CHECK_PATTERN.test(criterion.normalize("NFC"));
}

// The same criterion however an agent copied it: without its number, its proof or "(kiểm tay)".
export function criterionKey(criterion: string): string {
  return criterion
    .normalize("NFC")
    .replace(/^\s*\d+[.)]\s*/, "")
    .replace(/\s*[—–-]+\s*(?:proof|bằng chứng)\s*:[\s\S]*$/iu, "")
    .replace(/\(kiểm tay\)/giu, "")
    .replace(/[`*_"“”.]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

const PROOF_TEXT_PATTERN = /\b(?:proof|bằng chứng)\s*:|\(kiểm tay\)/iu;

// unwritten: it runs a test or a script that is not there yet, which the developer will write.
// broken: the command itself is wrong (a syntax error, an unknown option), so it can never pass.
export type ProbeOutcome = "fails" | "passes" | "cannot-run" | "unwritten" | "broken";

// An unknown option of the product's own command is the missing feature, not a broken command; a
// module without the export asked for is, too.
const BROKEN_COMMAND_PATTERN = /\[eval\d*\][\s\S]*SyntaxError(?!: The requested module)|File "<string>"[\s\S]*SyntaxError|syntax error near|syntax error: |unexpected EOF while looking|unterminated quoted string|node: bad option/i;
// A package the command needs is not installed: nothing to do with the feature.
const MISSING_PACKAGE_PATTERN = /Cannot find (?:module|package) '(?:@[\w.-]+\/)?[\w][\w.-]*'/;
const SCRIPT_FILE_PATTERN = /\.(?:mjs|cjs|jsx?|mts|cts|tsx?|py|sh|rb|go|php|ps1|spec|test)$/i;

// What a proof command did on the target branch, before the change. Only a command that ran and
// failed because the feature is missing proves anything later.
export function probeOutcomeOf(result: CheckResult, fileExists: (file: string) => boolean): { outcome: ProbeOutcome; detail: string } {
  const missing = commandWords(result.command).filter((word) => SCRIPT_FILE_PATTERN.test(word) && !/[*?{]/.test(word) && !fileExists(word));
  if (hasNoTests(result)) return { outcome: "unwritten", detail: missing.length > 0 ? `chưa có ${missing.join(", ")}` : "chưa có test nào khớp với lệnh" };
  if (!isFailure(result)) return { outcome: "passes", detail: "" };
  if (missing.length > 0) return { outcome: "unwritten", detail: `chưa có ${missing.join(", ")}` };
  const line = firstMatchingLine(result);
  if (BROKEN_COMMAND_PATTERN.test(result.tail)) return { outcome: "broken", detail: line };
  if (result.isTimedOut) return { outcome: "cannot-run", detail: "quá giờ" };
  const kind = classifyCheckFailure(result);
  if (kind === "transient") return { outcome: "cannot-run", detail: `cần một service đang chạy; lệnh phải tự bật và tắt nó (${line})` };
  if (result.exitCode === null || kind !== "code") return { outcome: "cannot-run", detail: line };
  if (MISSING_PACKAGE_PATTERN.test(result.tail)) return { outcome: "cannot-run", detail: `thiếu package: ${MISSING_PACKAGE_PATTERN.exec(result.tail)?.[0] ?? line}` };
  return { outcome: "fails", detail: line };
}

function commandWords(command: string): string[] {
  return parseCommand(command)
    .parts.flatMap((part) => part.match(/"[^"]*"|'[^']*'|\S+/g) ?? [])
    .filter((word) => !/\s/.test(word) && !word.startsWith("-"))
    .map((word) => word.replace(/^["']|["']$/g, "").replaceAll("\\", "/"));
}

// The script and test files a command names.
export function filesNamedIn(command: string): string[] {
  return commandWords(command).filter((word) => SCRIPT_FILE_PATTERN.test(word));
}

export interface ProbedCommand {
  command: string;
  outcome: ProbeOutcome;
  detail: string;
}

// How each criterion will be proven, judged at intake: its planned command must run on the target
// branch and fail there, before the change. probed is null when the repository turned probing off.
export function planProofs(criteria: readonly string[], plan: readonly (string | null)[], probed: readonly ProbedCommand[] | null, allowed: readonly string[]): { proofPlan: PlannedProof[]; problems: string[] } {
  const results = new Map((probed ?? []).map((result) => [result.command, result]));
  const proofPlan = criteria.map((criterion, index): PlannedProof => {
    const command = plan[index] ?? null;
    if (isManualCriterion(criterion)) return { criterion, command, status: "manual", detail: "người giao việc chấp nhận tự kiểm trên PR" };
    if (!command) return { criterion, command: null, status: "none", detail: "chưa có lệnh nào để Agent Fleet tự kiểm tiêu chí này" };
    if (!isCommandAllowed(command, allowed)) return { criterion, command, status: "cannot-run", detail: "developer không được chạy lệnh này" };
    if (!probed) return { criterion, command, status: "fails", detail: "repo tắt chạy thử (probeAcceptance), nên lệnh chưa được chạy" };
    const result = results.get(command);
    if (!result) return { criterion, command, status: "cannot-run", detail: "chưa chạy thử được trên nhánh đích" };
    if (result.outcome === "unwritten") return { criterion, command, status: "unwritten", detail: `${result.detail}; developer sẽ viết (nếu gõ sai tên thì sửa lệnh)` };
    if (result.outcome === "broken") return { criterion, command, status: "broken", detail: `lệnh viết sai, không bao giờ pass được: ${result.detail}` };
    if (result.outcome === "passes") return { criterion, command, status: "passes", detail: "đã pass trên nhánh đích, trước khi có thay đổi" };
    if (result.outcome === "cannot-run") return { criterion, command, status: "cannot-run", detail: `không chạy được ở đây: ${result.detail}` };
    return { criterion, command, status: "fails", detail: `fail trên nhánh đích như mong đợi: ${result.detail}` };
  });
  const problems = proofPlan.flatMap((proof, index) => {
    const name = `Tiêu chí ${index + 1} "${proof.criterion}"`;
    if (proof.status === "none") return [`${name} chưa có cách nào để Agent Fleet tự kiểm. Viết lại cho kiểm được (ai, ở đâu, trường hợp nào, ra kết quả gì), hoặc thêm "(kiểm tay)" ở cuối dòng nếu bạn chấp nhận tự kiểm trên PR.`];
    if (proof.status === "passes") return [`${name}: lệnh \`${proof.command}\` đã pass trên nhánh đích, nên không chứng minh được thay đổi. Hoặc tiêu chí đã đạt sẵn, hoặc tiêu chí chưa nói rõ điều gì phải khác đi.`];
    if (proof.status === "broken") return [`${name}: \`${proof.command}\` — ${proof.detail}. Sửa lại lệnh.`];
    if (proof.status === "cannot-run") return [`${name}: lệnh \`${proof.command}\` ${proof.detail}. Sửa môi trường hoặc quyền của developer, hoặc thêm "(kiểm tay)" ở cuối dòng.`];
    return [];
  });
  return { proofPlan, problems };
}

// Each criterion must say how it is proven: "— Proof: <a request, a screen or a script, and what it
// must show>", or "(kiểm tay)" when its author will check it on the pull request.
export function criteriaWithoutProof(criteria: readonly string[]): string[] {
  return criteria.filter((criterion) => !PROOF_TEXT_PATTERN.test(criterion));
}
