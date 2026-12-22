import type { PlannedProof, Task } from "@agent-fleet/shared";
import { criteriaOf } from "@agent-fleet/shared";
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

const COMMAND_SEPARATOR = /\s*(?:&&|\|\||;|\|)\s*/;

// Claude Code matches an allowlist entry on whole words ("pnpm test" allows "pnpm test --run"), and
// an entry ending in "/" as a path prefix. A compound command needs every part allowed.
export function isCommandAllowed(command: string, allowlist: readonly string[]): boolean {
  if (allowlist.includes(ANY_COMMAND)) return true;
  return command
    .split(COMMAND_SEPARATOR)
    .map((part) => part.trim().replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, ""))
    .filter(Boolean)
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
const PROOF_TEXT_PATTERN = /\b(?:proof|bằng chứng)\s*:|\(kiểm tay\)/iu;

export interface ProbedCommand {
  command: string;
  outcome: "fails" | "passes" | "cannot-run";
  detail: string;
}

// How each criterion will be proven, judged at intake: its planned command must run on the target
// branch and fail there, before the change. probed is null when nothing was run.
export function planProofs(criteria: readonly string[], plan: readonly (string | null)[], probed: readonly ProbedCommand[] | null, allowed: readonly string[]): { proofPlan: PlannedProof[]; problems: string[] } {
  const results = new Map((probed ?? []).map((result) => [result.command, result]));
  const proofPlan = criteria.map((criterion, index): PlannedProof => {
    const command = plan[index] ?? null;
    if (MANUAL_CHECK_PATTERN.test(criterion)) return { criterion, command, status: "manual", detail: "người giao việc chấp nhận tự kiểm trên PR" };
    if (!command) return { criterion, command: null, status: "none", detail: "chưa có lệnh nào để Agent Fleet tự kiểm tiêu chí này" };
    if (!isCommandAllowed(command, allowed)) return { criterion, command, status: "cannot-run", detail: "developer không được chạy lệnh này" };
    const result = results.get(command);
    if (!result) return { criterion, command, status: "fails", detail: "chưa chạy thử trên nhánh đích" };
    if (result.outcome === "passes") return { criterion, command, status: "passes", detail: "đã pass trên nhánh đích, trước khi có thay đổi" };
    if (result.outcome === "cannot-run") return { criterion, command, status: "cannot-run", detail: `không chạy được ở đây: ${result.detail}` };
    return { criterion, command, status: "fails", detail: `fail trên nhánh đích như mong đợi: ${result.detail}` };
  });
  const problems = proofPlan.flatMap((proof, index) => {
    const name = `Tiêu chí ${index + 1} "${proof.criterion}"`;
    if (proof.status === "none") return [`${name} chưa có cách nào để Agent Fleet tự kiểm. Viết lại cho kiểm được (ai, ở đâu, trường hợp nào, ra kết quả gì), hoặc thêm "(kiểm tay)" ở cuối dòng nếu bạn chấp nhận tự kiểm trên PR.`];
    if (proof.status === "passes") return [`${name}: lệnh \`${proof.command}\` đã pass trên nhánh đích, nên không chứng minh được thay đổi. Hoặc tiêu chí đã đạt sẵn, hoặc tiêu chí chưa nói rõ điều gì phải khác đi.`];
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
