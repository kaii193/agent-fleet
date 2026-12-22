import type { Task } from "@agent-fleet/shared";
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
