import type { Task, TaskPriority, TaskRisk } from "@agent-fleet/shared";
import { dependencyGateOf, TRUST_TASK_FIELDS, type DependencyContext } from "./dependency-gate.ts";

export const ACTIVE_TASK_STAGES: ReadonlySet<Task["stage"]> = new Set(["checking", "planning", "developing", "reviewing"]);
const PRIORITY_ORDER: Record<TaskPriority, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };

export interface ReadinessVerdict {
  needsIssue: boolean;
  risk: TaskRisk | null;
  reasons: string;
  commitTitle: string | null;
  // Parts of the request no "Done when:" line covers, or null when every part is covered.
  uncovered: string | null;
  // Problems with the task itself, each a question its author can answer.
  specProblems: string[];
  // The command planned to prove criterion n (index n - 1), or null for none; null when the
  // supervisor gave no plan at all.
  proofPlan: (string | null)[] | null;
}

const ISSUE_PATTERN = /^\s*\**issue:\**\s*(required|not-required)\b/im;
const RISK_PATTERN = /^\s*\**risk:\s*(low|medium|high)\b/im;
const REASONS_PATTERN = /^\s*\**reasons:\**\s*(.+)$/im;
const COMMIT_PATTERN = /^\s*\**commit:\**\s*`?([a-z]+(?:\([a-z0-9-]+\))?!?: .+?)`?\s*$/im;
const MAX_COMMIT_TITLE_LENGTH = 100;
const UNCOVERED_PATTERN = /^\s*\**uncovered:\**\s*(.+)$/im;
const SPEC_PATTERN = /^\s*\**spec:\**\s*(.+)$/im;
const PROOF_PATTERN = /^\s*\**proof\s+(\d+):\**\s*(?:`([^`]+)`|(.*))$/gim;
const NONE_PATTERN = /^(none|không|khong)\b/i;
const RISKS: Record<string, TaskRisk> = { low: "low", medium: "medium", high: "high" };

export function readReadinessVerdict(finalMessage: string): ReadinessVerdict | null {
  const risk = RISKS[RISK_PATTERN.exec(finalMessage)?.[1]?.toLowerCase() ?? ""] ?? null;
  if (!risk) return null;
  const reasons = REASONS_PATTERN.exec(finalMessage)?.[1]?.trim() ?? "";
  const commitTitle = COMMIT_PATTERN.exec(finalMessage)?.[1]?.trim().slice(0, MAX_COMMIT_TITLE_LENGTH) ?? null;
  const uncovered = UNCOVERED_PATTERN.exec(finalMessage)?.[1]?.trim() ?? "";
  const spec = SPEC_PATTERN.exec(finalMessage)?.[1]?.trim() ?? "";
  const specProblems = spec && !NONE_PATTERN.test(spec) ? spec.split(/\s+;\s+/).map((problem) => problem.trim()).filter(Boolean) : [];
  const proofs = [...finalMessage.matchAll(PROOF_PATTERN)];
  const proofPlan = proofs.length === 0 ? null : proofs.reduce<(string | null)[]>((plan, match) => {
    const index = Number(match[1]) - 1;
    if (index >= 0 && index < 50) plan[index] = match[2]?.trim() || null;
    return plan;
  }, []);
  return { needsIssue: ISSUE_PATTERN.exec(finalMessage)?.[1]?.toLowerCase() === "required", risk, reasons, commitTitle, uncovered: uncovered && !NONE_PATTERN.test(uncovered) ? uncovered : null, specProblems, proofPlan: proofPlan ? Array.from(proofPlan, (command) => command ?? null) : null };
}

export function pickTasksToStart(tasks: readonly Task[], capacity: number, context: DependencyContext = TRUST_TASK_FIELDS): Task[] {
  if (capacity <= 0) return [];
  const heldFeatureIds = new Set(tasks.filter((task) => task.integrationBranch && task.isHeld).map((task) => task.id));
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  return tasks
    .filter((task) => task.stage === "backlog" && dependencyGateOf(task, tasksById, context).ready)
    .filter((task) => !task.integrationBranch || task.dependsOn.length > 0)
    .filter((task) => !task.parentId || !heldFeatureIds.has(task.parentId))
    .sort((left, right) => PRIORITY_ORDER[left.priority] - PRIORITY_ORDER[right.priority] || left.createdAt.localeCompare(right.createdAt))
    .slice(0, capacity);
}

export function countActiveTasks(tasks: readonly Task[]): number {
  return tasks.filter((task) => ACTIVE_TASK_STAGES.has(task.stage)).length;
}
