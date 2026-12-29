import type { CriterionResult, CriterionSection, ProofCheck, Task } from "@agent-fleet/shared";
import { acceptanceProofOf, criteriaOf, criterionKey, criterionSectionsOf, describeClosure, gapReasonsText, handoverGapsShownOf, labelLineOf, quotedLinesOf, rejectionTextOf, splitCriterion, withoutFileNames, writtenSummaryOf } from "@agent-fleet/shared";
import { blockedActionOf } from "./blocked-dependency";
import { groupKeyOf, isNeedsYouGroup, pullRequestsOf, type BoardContext, type GroupKey } from "./board-groups";
import { FAILURE_KIND_LABELS, summarizeFailure } from "./failure-text";
import { formatClock } from "./format";
import { dependencyWaitTextOf, shortNameOf, statusLineOf, WRITTEN_AGAIN_TEXT } from "./task-status-line";

export type StepState = "done" | "current" | "stopped" | "next";
export type StepName = Task["steps"][number]["role"] | "gather";
export type CriterionMark = "met" | "not-met" | "unchecked";

export interface ProgressStep {
  name: StepName;
  state: StepState;
}

export interface CriterionRow {
  criterion: string;
  outcome: string;
  proof: string | null;
  mark: CriterionMark;
  isManual: boolean;
  evidence: string | null;
  check: ProofCheck | null;
}

export interface CriteriaView {
  rows: CriterionRow[];
  notes: string | null;
}

const ENDED_STAGES: ReadonlySet<Task["stage"]> = new Set(["done", "rejected", "not-needed"]);
const DEFAULT_STOP_ACTION = "The task stopped. Resume it, or pass what is done.";
const MANUAL_PATTERN = /\(kiểm tay\)/iu;
const SUB_TAG_PATTERN = /<\/?sub>/g;

export function summaryTextOf(task: Task): string | null {
  return writtenSummaryOf(task.description) ?? task.descriptionSummary ?? null;
}

function isParkedWithQuestion(task: Task): boolean {
  return task.stage === "on-hold" && !task.isChecked && task.checkRunId === null && Boolean(task.readinessNote);
}

function stopActionOf(task: Task): string {
  return rejectionTextOf(task) || task.needsPerson || summarizeFailure(task)?.needed || task.failureSummary || DEFAULT_STOP_ACTION;
}

const PULL_REQUEST_GROUPS: ReadonlySet<GroupKey> = new Set(["setup", "pull-request", "agents-stuck", "waiting-merge", "waiting-fix"]);

export function pullRequestActionOf(task: Task, board: BoardContext): string | null {
  if (!PULL_REQUEST_GROUPS.has(groupKeyOf(task, board))) return null;
  return pullRequestsOf(task, board)[0]?.standing.action ?? null;
}

export function personActionOf(task: Task, board: BoardContext): string | null {
  const pullRequestAction = pullRequestActionOf(task, board);
  if (pullRequestAction && isNeedsYouGroup(groupKeyOf(task, board))) return pullRequestAction;
  if (ENDED_STAGES.has(task.stage)) return null;
  const blockedAction = blockedActionOf(task, board.tasksById);
  if (blockedAction) return blockedAction;
  const group = groupKeyOf(task, board);
  if (group === "rescue-gave-up") return statusLineOf(task, { group, waitsFor: [] });
  if (task.stage === "failed") return group === "decide" ? stopActionOf(task) : null;
  if (group === "decide" || isParkedWithQuestion(task)) return statusLineOf(task, { group, waitsFor: [] });
  return task.needsPerson;
}

function stopReasonOf(task: Task, group: GroupKey): string {
  const gaps = handoverGapsShownOf(task);
  if (gaps.length > 0 && group === "waiting-fix") return `Task bị từ chối: ${gapReasonsText(gaps)}. ${WRITTEN_AGAIN_TEXT}.`;
  if (gaps.length > 0) return `Task bị từ chối: ${gapReasonsText(gaps)}.`;
  const reason = task.failureSummary || (task.failureKind ? `The task stopped: ${FAILURE_KIND_LABELS[task.failureKind]}.` : "The task stopped before it was finished.");
  if (group !== "retrying") return reason;
  if (!task.isRetryable) return `${reason} The Task Rescue Worker takes it next.`;
  return `${reason} It retries by itself ${task.nextAttemptAt ? `at ${formatClock(task.nextAttemptAt)}` : "soon"}.`;
}

export function endReasonOf(task: Task, board: BoardContext): string | null {
  const group = groupKeyOf(task, board);
  switch (task.stage) {
    case "done":
      return `${statusLineOf(task, { group, waitsFor: [] })}.`;
    case "rejected":
      return "It was rejected, so nothing more is done on it.";
    case "not-needed":
      return task.closure ? describeClosure(task.closure) : "It is no longer needed.";
    case "failed":
      return stopReasonOf(task, group);
    default:
      return null;
  }
}

export function shortNameWithoutFiles(title: string): string {
  return shortNameOf(withoutFileNames(title));
}

export function currentActivityOf(task: Task, board: BoardContext, waitsFor: readonly string[]): string | null {
  if (ENDED_STAGES.has(task.stage) || task.stage === "failed" || personActionOf(task, board) !== null) return null;
  return statusLineOf({ ...task, reviewSummary: null }, { group: groupKeyOf(task, board), waitsFor, waitText: dependencyWaitTextOf(task, board.tasksById, shortNameWithoutFiles), pullRequestAction: pullRequestActionOf(task, board) });
}

const ACTIVE_STAGES: ReadonlySet<Task["stage"]> = new Set(["planning", "awaiting-approval", "developing", "reviewing"]);
const STOPPED_STAGES: ReadonlySet<Task["stage"]> = new Set(["failed", "rejected", "not-needed"]);

function stateOfCurrentStep(stage: Task["stage"]): StepState {
  if (ACTIVE_STAGES.has(stage)) return "current";
  return STOPPED_STAGES.has(stage) ? "stopped" : "next";
}

function gatherStateOf(task: Task): StepState {
  if (task.stage === "landing") return "current";
  if (task.stage !== "done") return "next";
  if (task.landings.some((landing) => landing.state === "open")) return "current";
  const isClosedUnmerged = task.landings.some((landing) => landing.state === "closed") && !task.landings.some((landing) => landing.state === "merged");
  return isClosedUnmerged ? "stopped" : "done";
}

export function progressStepsOf(task: Task): ProgressStep[] {
  if (task.steps.length === 0) return [];
  const areAllDone = task.stage === "done" || task.stage === "landing";
  const steps = task.steps.map((step, index): ProgressStep => {
    if (areAllDone || index < task.stepIndex) return { name: step.role, state: "done" };
    return { name: step.role, state: index === task.stepIndex ? stateOfCurrentStep(task.stage) : "next" };
  });
  return [...steps, { name: "gather", state: gatherStateOf(task) }];
}

function markOf(result: CriterionResult | null, check: ProofCheck | null): CriterionMark {
  if (check?.strength === "failed" || result === "not-met") return "not-met";
  if (result === "met" || (result === null && check?.strength === "rerun")) return "met";
  return "unchecked";
}

function rowOf(criterion: string, section: CriterionSection | null, checks: readonly ProofCheck[]): CriterionRow {
  const key = criterionKey(criterion);
  const check = checks.find((candidate) => criterionKey(candidate.criterion) === key) ?? null;
  const result = section?.result ?? null;
  return {
    criterion,
    ...splitCriterion(criterion),
    mark: markOf(result, check),
    isManual: result === "manual" || MANUAL_PATTERN.test(criterion.normalize("NFC")),
    evidence: section?.body.replace(SUB_TAG_PATTERN, "") || null,
    check,
  };
}

function matchSections(criteria: readonly string[], sections: readonly CriterionSection[]): (CriterionSection | null)[] {
  const byKey = criteria.map((criterion) => sections.find((section) => criterionKey(section.criterion ?? "") === criterionKey(criterion)) ?? null);
  if (sections.length !== criteria.length) return byKey;
  const matched = new Set(byKey);
  return byKey.map((section, index) => {
    const samePlace = sections[index] ?? null;
    return section ?? (matched.has(samePlace) ? null : samePlace);
  });
}

export function criteriaViewOf(task: Task, review: string | null): CriteriaView {
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const proof = review ? acceptanceProofOf(review) : null;
  const parts = proof ? criterionSectionsOf(proof) : [];
  const sections = parts.filter((part) => part.criterion !== null);
  const matches = matchSections(criteria, sections);
  const checks = task.proofChecks ?? [];
  const used = new Set(matches);
  const extra = sections.filter((section) => !used.has(section));
  return {
    rows: [...criteria.map((criterion, index) => rowOf(criterion, matches[index] ?? null, checks)), ...extra.map((section) => rowOf(section.criterion ?? "", section, checks))],
    notes: parts.find((part) => part.criterion === null)?.body.replace(SUB_TAG_PATTERN, "") || null,
  };
}

export function withLabelHeadings(description: string): string {
  const lines = description.split(/\r?\n/);
  const areQuoted = quotedLinesOf(lines);
  return lines
    .flatMap((line, index) => {
      const labelLine = areQuoted[index] ? null : labelLineOf(line);
      if (!labelLine) return [line];
      return labelLine.text ? [`### ${labelLine.label}:`, "", labelLine.text] : [`### ${labelLine.label}:`];
    })
    .join("\n");
}
