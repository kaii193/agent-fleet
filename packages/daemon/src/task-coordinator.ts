import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { HandoverGap, LandingPullRequest, MergeReason, PersonTodoKind, TaskCheckResult, ProofCheck, RunEvent, AntiStuckSettings, LedgerRound, StopKind, TaskBudget, TaskQuestion, TestAccount, AgentProfile, FailureKind, Project, ReviewVerdict, Run, RunRole, StepRole, SweepTaskNote, ReviewReturns, Task, TaskCardNote, TaskClosure, TaskClosureReference, TaskDecision, TaskRescueAttempt, TaskRescueGiveUp, TaskDocument, TaskDocuments, TaskGoal, TaskLanding, TaskMode, TaskPriority, TaskRecovery, TaskRisk, TaskSource, TaskStack, Workflow, WorkflowStep } from "@agent-fleet/shared";
import { acceptanceProofOf, canMarkDoneElsewhere, criteriaOf, criterionProofsOf, existingProofFilesOf, isDoneElsewhere, isDoneForDependents, isNothingToDo, isSameCardNote, localImagesOf, mergePersonTodos, openSetupTodos, PERSON_TODO_HEADING, personTodosOfKind, personTodoText, readPersonTodo, sectionOf, PROOF_SECTION_HEADING, proofGapOf, handoverGapOf, readSuspectChange, rejectionTextFor, suspectSummaryOf, suspectTodoOf, USER_TEST_HEADING, userTestOf, withoutLocalImages, writtenSummaryOf } from "@agent-fleet/shared";
import { z } from "zod";
import { BLOCKED_AND_QUESTIONS_INSTRUCTION, GOAL_VERDICT_INSTRUCTION, readBlocked, readQuestions } from "./goal-verdict.ts";
import { withOwnerConfirmation } from "./owner-choice.ts";
import { bestRoundOf, checkName, changedFilesOf, changesDependencies, hashText, judgeProgress, matchingPaths, regressedChecks, type ProgressJudgement } from "./progress.ts";
import { HANDOFF_FILE, handoffInstruction, hasHandoffFor, renderRoundContext, ROUNDS_FILE } from "./round-context.ts";
import { snapshotRef } from "./snapshot.ts";
import { criterionKey, filesNamedIn, findHandoverGaps, findProofPlanGaps, isManualCriterion, planProofs, PULL_REQUEST_BRANCH, TARGET_BRANCH, type HandoverFacts, type ProbedCommand, type ProbeOutcome } from "./handover-gate.ts";
import { triedFrom } from "./tried.ts";
import { classifyCheckFailure, hasNoTests, isFailure, passedWithoutTests, type CheckResult } from "./check-compare.ts";
import { isCommandAllowed } from "./handover-gate.ts";
import { asksForWholeSuite, gateCommandsProving, gatesAskedAlongside, hasTestGate, isGateCommand, leavesNamedCheckUncovered, refusesOnlyGates } from "./fleet-run-criteria.ts";
import { insertProofBlocks, withoutProofBlocks } from "./proof-blocks.ts";
import { suspectChangesOf } from "./suspect-changes.ts";
import { COMMAND_CANNOT_RUN_TEXT, probeFailureTextOf, servicesNotReadyText } from "./intake-stop.ts";
import { budgetLine, plainStopLine, renderStopReport } from "./stop-report.ts";
import { readReadinessVerdict, type ReadinessVerdict } from "./task-scheduler.ts";
import { dependencyGateOf, WAITING_STAGES, type DependencyContext } from "./dependency-gate.ts";
import { noteForOpenSetup, personWaitingNote } from "./landing-note.ts";
import { closedBaseReason, doneInAnotherRepositoryReason, pullRequestInAnotherRepository, workNotOnTargetReason, type ClosedStanding, type MissingWork, type StackStanding } from "./stack-keeper.ts";
import { branchNameFor, childBranchName, fallbackCommitTitle, PullRequestRulesError, type PullRequestFacts, type PullRequestState } from "./task-landing.ts";
import { AFTER_MERGE_HEADING, NOTES_HEADING, openBoxesOf } from "./person-todo-body.ts";
import { fitPullRequestBody } from "./pull-request-body.ts";
import type { CardSummary, CardToSummarize, DescriptionToSummarize, FailureToSummarize } from "./plain-summary.ts";
import { ANY_COMMAND, describeAnyCommand } from "./command-rules.ts";
import { REMOVE_FILE_COMMAND } from "./claude-command.ts";
import { contradictedCommands, fullGoal, GOAL_CONDITION_LIMIT, MAX_DECISION_LENGTH, maxGoalLength, unacceptedScripts, unprovableEvidenceIn } from "./goal-text.ts";
import { countReturn, DIAGNOSE_AT_RETURN, isSafeToRerun, MAX_RERUN_COMMANDS, RERUN_TIMEOUT_MS, STOP_AT_RETURN } from "./review-returns.ts";
import { BLOCKING_RULES } from "./review-rules.ts";
import { NEEDED_PATTERN, SUMMARY_PATTERN } from "./stop-cause.ts";
import { activeMsOf, resumeBlocker } from "./run-continuation.ts";

// A task's work is proven when the verifier, an agent that knows nothing of the developer's run,
// reproduced every completion criterion itself and showed it met with its own evidence (a
// screenshot, a request and response, a script's or a command's output). Agent Fleet's own run of
// the repository's gates is not proof of the task: it only shows nothing else broke.
function isCleanPass(result: CheckResult | undefined): boolean {
  return result !== undefined && !isFailure(result) && !hasNoTests(result);
}

// The criteria the person who gave the task chose to check by hand, from the task as they wrote it:
// a planner that rewrites the list cannot drop them.
export function manualCriteriaOf(task: Task): string[] {
  const byKey = new Map<string, string>();
  for (const criterion of [...criteriaOf(task.description), ...task.criteria]) if (isManualCriterion(criterion) && !byKey.has(criterionKey(criterion))) byKey.set(criterionKey(criterion), criterion);
  return [...byKey.values()];
}

export function isProven(task: Task): boolean {
  return unprovenReasonsOf(task).length === 0;
}

function rerunReasonsOf(task: Task, manualKeys: ReadonlySet<string>): MergeReason[] {
  const unproven = (task.proofChecks ?? []).filter((check) => check.strength !== "rerun" && !manualKeys.has(criterionKey(check.criterion)));
  const failedCount = unproven.filter((check) => check.strength === "failed").length;
  const notRunCount = unproven.length - failedCount;
  return [
    ...(notRunCount > 0 ? [{ code: "not-rerun" as const, text: `${notRunCount} tiêu chí chưa được chạy lại` }] : []),
    ...(failedCount > 0 ? [{ code: "not-rerun" as const, text: `${failedCount} tiêu chí chạy lại không đạt` }] : []),
  ];
}

// Proven means every criterion was shown to work by a command Agent Fleet ran again itself, and
// nothing in the change needs a person's eye; anything less waits for a person to merge.
export function unprovenReasonsOf(task: Task): MergeReason[] {
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const manual = manualCriteriaOf(task);
  const suspects = task.suspectChanges ?? [];
  const notReviewedText = task.reviewVerdict === null ? "Chưa có agent nào kiểm kết quả của task" : "Kết quả kiểm chưa đạt";
  return [
    ...(criteria.length === 0 ? [{ code: "no-criteria" as const, text: "Task không có tiêu chí hoàn thành" }] : []),
    ...(task.reviewVerdict !== "clear" ? [{ code: "not-reviewed" as const, text: notReviewedText }] : []),
    ...rerunReasonsOf(task, new Set(manual.map(criterionKey))),
    ...(manual.length > 0 ? [{ code: "manual" as const, text: `${manual.length} tiêu chí cần bạn kiểm tay` }] : []),
    ...(task.isCodeUnreviewed ? [{ code: "code-unreviewed" as const, text: "Code chưa được review" }] : []),
    ...(suspects.length > 0 ? [{ code: "suspect-changes" as const, text: suspectSummaryOf(suspects) }] : []),
  ];
}

// What still holds the merge once the verdict is dropped as outdated. The verdict also stood for the
// criteria the verifier did not find met, which have no proof check: those count as not run again here.
// It stood for a failed acceptance command too.
export function reasonsWithoutVerdictOf(task: Task): MergeReason[] {
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const recorded = task.proofChecks ?? [];
  const recordedKeys = new Set(recorded.map((check) => criterionKey(check.criterion)));
  const missing = criteria.filter((criterion) => !recordedKeys.has(criterionKey(criterion))).map((criterion): ProofCheck => ({ criterion, strength: "weak", command: null, detail: "" }));
  const unproven = unprovenReasonsOf({ ...task, proofChecks: [...recorded, ...missing] }).filter(({ code }) => code !== "not-reviewed");
  const acceptance = unprovenAcceptanceOf(task);
  return acceptance ? [...unproven, { code: "not-rerun", text: acceptance }] : unproven;
}

// CI runs the gates again on a newer commit, but not the acceptance commands of the task.
// No recorded checks means they never ran, or that a failed command was replaced and the new one did not run yet.
function unprovenAcceptanceOf(task: Task): string | null {
  if (!task.verification) return task.acceptance.length > 0 ? "Lệnh nghiệm thu của task chưa được chạy" : null;
  if (task.verification.passed) return null;
  const { failures } = task.verification;
  const isFailing = failures.length === 0 || failures.some((failure) => task.acceptance.some((command) => failure.includes(`\`${command}\``)));
  return isFailing ? "Lệnh nghiệm thu của task chạy lần cuối không đạt" : null;
}

// The task stopped with a blocking result, and the pull request then moved on to a commit the task did
// not push: the result says nothing about that commit.
export function isVerdictOutdated(task: Task, url: string, headSha: string, isMoving: boolean): boolean {
  if (isMoving || task.reviewVerdict !== "blocking") return false;
  const pushedByTask = task.landings.filter((landing) => landing.prUrl === url).map((landing) => landing.agentHead);
  return pushedByTask.length > 0 && pushedByTask.every((head) => Boolean(head) && head !== headSha);
}

export function mayMergeByItself(task: Task): boolean {
  return task.risk !== "high" && isProven(task);
}

function draftAsTask(draft: TaskDraft, fixesPullRequest: Task["fixesPullRequest"]): Task {
  return { ...draft, criteria: [], acceptance: draft.acceptance ?? [], fixesPullRequest } as unknown as Task;
}

// The planned proofs worth trying before the change: a gate is expected to pass there already.
function commandsToProbe(criteria: readonly string[], plan: readonly (string | null)[], allowed: readonly string[], gateLists: readonly (readonly string[])[]): string[] {
  return plan.filter((command, index): command is string => command !== null && isCommandAllowed(command, allowed) && gateLists.every((gates) => gateCommandsProving(criteria[index] ?? "", gates).length === 0));
}

function withSetupTodos(landing: TaskLanding, setupTodos: string[]): TaskLanding {
  if (!landing.pullRequest) return landing;
  const note = noteForOpenSetup(landing.note, setupTodos.length);
  const isUpToDate = note === landing.note && isDeepStrictEqual(landing.pullRequest.setupTodos, setupTodos);
  return isUpToDate ? landing : { ...landing, note, pullRequest: { ...landing.pullRequest, setupTodos } };
}

function isSameReference(saved: TaskClosureReference, given: TaskClosureReference): boolean {
  if (saved.kind === "commit") return given.kind === "commit" && saved.commit.startsWith(given.commit);
  return given.kind === "pull-request" && saved.url.toLowerCase() === given.url.toLowerCase();
}

function correctsDoneElsewhere(task: Task, reference: TaskClosureReference): boolean {
  return isDoneElsewhere(task) && Boolean(task.closure && !isSameReference(task.closure.reference, reference));
}

export function landingTitleOf(task: Task): string {
  return task.commitTitle ?? fallbackCommitTitle(task.title);
}

// Agent Fleet runs the repository's gates only in the review step.
function hasReviewStep(task: Task): boolean {
  return task.steps.some((step) => step.role === "review");
}

function describeFleetRunCriterion({ number, criterion, checks }: FleetRunCriterion): string {
  return `${number}. ${criterion} (${commandsOf([{ checks }])})`;
}

function commandsOf(criteria: readonly Pick<FleetRunCriterion, "checks">[]): string {
  return [...new Set(criteria.flatMap(({ checks }) => checks.map(({ command }) => `\`${command}\``)))].join(", ");
}

function fleetRunProofCheck({ criterion, checks }: FleetRunCriterion): ProofCheck {
  return { criterion, strength: "rerun", command: [...new Set(checks.map(({ command }) => command))].join(" && "), detail: "Agent Fleet tự chạy lệnh kiểm chung của repository và lệnh pass." };
}

function describeEarlierWork(task: Task, earlierTitle: string | undefined): string {
  if (!task.stack) return "";
  return `This task builds on work that is not merged yet: ${earlierTitle ? `task "${earlierTitle}", ` : ""}pull request ${task.stack.prUrl}, branch \`${task.stack.branch}\`. The worktree starts from that branch, so its code is already there: use it, do not write it again, undo it or list it as your change. This task's pull request goes on top of that one and merges after it.`;
}

function closedWithoutMergeReason(url: string | null): string {
  return `The pull request ${url} was closed without merging`;
}

export class TaskError extends Error {
  override name = "TaskError";
}

export interface TaskRunSpec {
  taskId: string;
  role: Extract<RunRole, "plan" | "dev" | "review" | "supervise" | "diagnose">;
  projectId: string;
  agentId: string;
  prompt: string;
  extraDirs: string[];
  instructions: string | null;
  goalRounds: number | null;
  reuseRunId: string | null;
  model?: string | null;
  resumeSessionId?: string | null;
}

export interface EnvironmentCheck {
  ok: boolean;
  detail: string;
}

export interface AcceptanceProbe {
  ran: boolean;
  report: string;
  cannotRun: string | null;
  alreadyPasses: string[];
  // Every command run on the target branch, acceptance commands and planned proofs alike.
  results?: { command: string; outcome: ProbeOutcome; detail: string }[];
}

interface IntakeStop {
  plain: string;
  gaps?: readonly HandoverGap[];
}

function rejectionOf(gaps: readonly HandoverGap[]): IntakeStop | null {
  return gaps.length > 0 ? { gaps, plain: rejectionTextFor(gaps) } : null;
}

export interface LandingRequest {
  branch: string;
  title: string;
  bodyFile: string;
  isAutoMergeAllowed: boolean;
  isDraft?: boolean;
  openSetupCount?: number;
}

export interface LandingOutcome {
  agentHead?: string | null;
  prUrl: string | null;
  autoMerge: boolean;
  state: TaskLanding["state"];
  note: string | null;
}

export interface CheckEvidence {
  command: string;
  result: string;
}

export interface TaskDraft {
  title: string;
  description: string;
  goal: TaskGoal | null;
  acceptance?: string[];
  mode: TaskMode;
  priority: TaskPriority;
  risk: TaskRisk | null;
  dependsOn: string[];
  waitForMerge?: boolean | undefined;
  targetBranch: string | null;
  parentId: string | null;
  integrationBranch: string | null;
}

export interface NewTask extends TaskDraft {
  homeProjectId: string;
  source: TaskSource | null;
  hold: boolean;
  fixesPullRequest?: Task["fixesPullRequest"];
  followsPullRequest?: Task["followsPullRequest"];
  // Without one the task gets the budget of its repository.
  budget?: TaskBudget | null;
  // Leaves the task On hold without intake, which then runs when the task is started.
  isCheckedLater?: boolean;
  checked?: Task["preChecked"];
}

export interface GateCheck {
  projectId: string;
  command: string;
}

// A criterion the repository's own gates prove, which Agent Fleet runs and judges itself.
interface FleetRunCriterion {
  // Its place in the task's list of criteria, from 1.
  number: number;
  criterion: string;
  checks: GateCheck[];
}

type DeveloperExit = "none" | "stopped" | "refused-gate";

export interface TaskHost {
  requireProject(projectId: string): Project;
  maskSecrets(text: string): string;
  requireAgent(agentId: string): AgentProfile;
  supervisorAgent(): AgentProfile | undefined;
  plannerAgent(): AgentProfile | undefined;
  workflowFor(task: Task, risk: TaskRisk): Workflow;
  describeDevelopersFor(projectId: string): string;
  finalMessageOf(runId: string): Promise<string>;
  maxReviewRounds(projectId: string): number;
  checkEvidenceOf(runId: string): Promise<CheckEvidence[]>;
  landsByPullRequest(projectId: string): boolean;
  // A repository nobody has configured yet: its finished work may stay on a local branch.
  acceptsLocalLanding(projectId: string): boolean;
  landRun(runId: string, request: LandingRequest): Promise<LandingOutcome>;
  pullRequestState(projectId: string, prUrl: string): Promise<PullRequestState>;
  pullRequestHead(projectId: string, prUrl: string): Promise<string | null>;
  pullRequestFacts?(projectId: string, prUrl: string): Promise<PullRequestFacts | null>;
  devAgentFor(projectId: string): AgentProfile | undefined;
  // The developer bound to the repository, else one bound to none.
  developerFor(projectId: string): AgentProfile | undefined;
  sharedSkillsOf(projectId: string): string[];
  workspaceProjectsOf(projectId: string): Project[];
  startTaskRun(spec: TaskRunSpec): Promise<Run>;
  areAgentsStopped(runIds: readonly string[]): boolean;
  isWorktreePresent(runId: string): boolean;
  queueResume(runId: string): void;
  queueReplacement(runId: string, reason: string, lastSnapshot: string | null): Run;
  cancelQueuedRun(runId: string, reason: string): void;
  startQueuedRuns(): void;
  requireRun(runId: string): Run;
  gatherTaskRun(runId: string): Promise<void>;
  removeRunWorktree(runId: string): Promise<void>;
  computeRunDiff(runId: string): Promise<string>;
  compareChecks(taskId: string): Promise<string>;
  // requiredGates: gates a criterion of the task asks for, which count even when they fail without its changes.
  verify(taskId: string, requiredGates: readonly GateCheck[]): Promise<VerificationOutcome>;
  createIssue(projectId: string, title: string, body: string): Promise<number>;
  developerLogOf(taskId: string): Promise<string>;
  runEventsOf(runId: string): Promise<RunEvent[]>;
  // Runs commands in the task's home worktree, as Agent Fleet runs its gates.
  runInHomeWorktree(taskId: string, commands: readonly string[], timeoutMs?: number): Promise<CheckResult[]>;
  gatesOf(projectId: string): string[];
  testAccountsOf(projectId: string): TestAccount[];
  prepareConflictResolution(taskId: string): Promise<string[]>;
  dependencyContext(): DependencyContext;
  updateStack(taskId: string, commitTitle: string): Promise<ClosedStanding | null>;
  stackStandingOf(task: Task): Promise<StackStanding>;
  persist(): Promise<void>;
  notifyTask(task: Task): void;
  reportError(message: string, error: unknown): void;
  summarizePlainly(failure: FailureToSummarize): Promise<string | null>;
  summarizeDescription(task: DescriptionToSummarize): Promise<string | null>;
  summarizeCard(card: CardToSummarize): Promise<CardSummary | null>;
  antiStuckOf(projectId: string): AntiStuckSettings;
  checkEnvironment(projectId: string): Promise<EnvironmentCheck>;
  snapshotRun(runId: string, ref: string, message: string): Promise<string | null>;
  restoreRun(runId: string, commit: string): Promise<string[]>;
  installInWorktree(runId: string, command: string): Promise<string>;
  probeAcceptance(taskId: string, extraCommands?: readonly string[]): Promise<AcceptanceProbe>;
  // The Task Rescue Worker is on and allowed to act on this repository's tasks.
  rescuerActsOn(projectId: string): boolean;
  // The repository's pull request rules ask for a linked issue.
  requiresIssue(projectId: string): boolean;
  // Runs commands on the target branch, before any change, in a worktree of its own.
  probeOnTarget(projectId: string, targetBranch: string | null, acceptance: readonly string[], extraCommands: readonly string[]): Promise<AcceptanceProbe>;
  now(): Date;
  createId(): string;
}

export interface VerificationOutcome {
  ran: boolean;
  passed: boolean;
  report: string;
  failures: string[];
  fingerprints?: string[];
  passing?: string[];
  blocking?: { kind: "environment" | "permission"; detail: string } | null;
}

const MAX_TITLE_LENGTH = 200;
const MAX_ACCEPTANCE_COMMANDS = 10;
const MAX_ACCEPTANCE_COMMAND_LENGTH = 500;
const MAX_NO_PROGRESS_ROUNDS = 3;
const VERIFICATION_FILE = "verification.md";
const DEVELOPER_LOG_FILE = "developer-log.md";
const CHECK_TIME_LIMIT = "15 minutes";
const PLAN_DECISIONS_PATTERN = /^##\s*Decisions\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im;
const PLAN_CRITERIA_PATTERN = /^##\s*Tiêu chí\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im;
const PERSON_TODO_HEADING_PATTERN = /^##\s*Cần người làm\s*$/i;
const PROOF_DIRECTORY = "proof";
const QC_DIRECTORY = "qc";
const PREVIOUS_REVIEW_FILE = "review-previous.md";
const CODE_REVIEW_FILE = "code-review.md";
const SUMMARY_FILE = "summary.md";
const PREVIOUS_CODE_REVIEW_FILE = "code-review-previous.md";
const MANUAL_DETAIL = "bạn đã chọn tự kiểm tiêu chí này (kiểm tay) lúc giao việc.";
const PROBE_FAILED = "Agent Fleet could not try the commands on the target branch: the worktree for it could not be made (see the daemon log). A developer's worktree would fail the same way.";
const MAX_MISSING_REPORTS = 1;
// Claude Code model aliases, strongest first.
const CODE_REVIEW_MODELS = ["opus", "sonnet"];
const RERUN_INSTRUCTION = "For each blocking problem that is not a criterion above, add a line `Chạy lại: `<command>`` right under it: one command, run from the worktree, that exits non-zero while the problem is there and zero once it is fixed. Agent Fleet runs it on the developer's fix before anyone reviews again. Make it cover the whole kind of problem with several different inputs, not one sentence or value, so a fix for that one case does not pass. Leave the line out when no such command can exist.";
const QC_SKIPPED_MARKER = "<!-- agent-fleet: qc skipped -->";
const MAX_CODE_REVIEW_BLOCKS = 2;
const STRONGER_MODEL = "opus";
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGES = 24;
const IMAGE_TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const EDGE_PATH = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const NONE_ITEM_PATTERN = /^(?:none|không có|n\/a)\b/i;
export const TASK_GUIDE_PATH = ".claude/skills/af-fleet-task/SKILL.md";
// Repositories set up before the af- prefix keep their rules under the old name.
export const LEGACY_TASK_GUIDE_PATH = ".claude/skills/gf-fleet-task/SKILL.md";
const TASK_GUIDE_NAMES = `\`${TASK_GUIDE_PATH}\` (or the older \`${LEGACY_TASK_GUIDE_PATH}\`)`;
const MANUAL_CHECKS_HEADING = /^(?:#+\s*)?(?:\**)?(?:manual checks[^\n]*|kiểm tay[^\n]*)$/im;
export const MAX_DESCRIPTION_LENGTH = 20_000;
const PLAN_FILE = "plan.md";
const ORDER_FILE = "order.json";
const REVIEW_FILE = "review.md";
const PROOF_FILE = "proof.md";
const PR_BODY_FILE = "pr-body.md";
const PULL_REQUEST_FACTS_MAX_AGE_MS = 5 * 60_000;
const PERSON_TODO_LABELS_INSTRUCTION = "Every line of that section starts with one label: `[before-merge]` for a setup that must exist before the change is merged (the pull request waits until a person confirms it), for example `- [before-merge] Thêm khoá MAP_API_KEY vào .env của server staging`; `[after-merge]` for something that can only be done once it is merged or deployed (it never holds the merge), for example `- [after-merge] Đăng nhập trên môi trường thật và mở trang Báo cáo`; `[note]` for something the person only needs to know, for example `- [note] Trang cũ vẫn mở được bằng link cũ`.";
const SUMMARY_TODO_PREFIXES: Record<PersonTodoKind, string> = { "before-merge": "[ ] ", "after-merge": "Sau khi merge: ", note: "Ghi chú: " };
const SUB_TASK_WORKFLOW_RISK: TaskRisk = "medium";
const BRANCH_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PARENT_OPEN_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "checking"]);
const ISSUE_REFERENCE_PATTERN = /(?:^|[^\w&])#(\d+)\b|github\.com\/[\w.-]+\/[\w.-]+\/issues\/(\d+)/g;
const DIFF_DIRECTORY = "diffs";
const DIAGNOSIS_FILE = "diagnosis.md";
const CHECK_EVIDENCE_FILE = "check-evidence.md";
const MAX_DIAGNOSES = 2;
const STOP_FILE = "stop.md";
const SHADOW_FILE = "anti-stuck-shadow.md";
const ACCEPTANCE_TODAY_FILE = "acceptance-today.md";
const GRANTED_ROUNDS = 4;
// While a task runs, what blocks it waits and is tried again (every 15 minutes, this many times)
// instead of waiting for a person; only intake stops a task for a person (2026-12-22 decision).
const WAIT_RETRIES = 8;
const WAIT_KINDS: ReadonlySet<StopKind> = new Set(["blocked", "environment", "permission"]);
const CHURN_KINDS: ReadonlySet<string> = new Set(["repeating", "no-result", "oscillating"]);
const RANDOM_WALK_REASON = "a second round in a row that only found new failures";
const INTAKE_STOP_KINDS: ReadonlySet<StopKind> = new Set(["not-ready", "probe", "environment"]);
const BUDGET_WARNING_SHARE = 0.8;
const ACTIVE_STAGES: ReadonlySet<Task["stage"]> = new Set(["planning", "awaiting-approval", "developing", "reviewing", "landing"]);
const ROUNDS_GUIDE = `Read it first: what earlier rounds changed and how Agent Fleet checked them, which criteria are already met (do not break them), what was ruled out, and the hand-over notes of earlier developers. Do not repeat an approach it lists as ruled out.`;
const DIAGNOSIS_SUMMARY_LENGTH = 400;
const DIAGNOSIS_PATTERN = /^\s*\**Diagnosis:\s*(code|conflict|environment|permission|spec)\b/im;
const ONLY_GATE_OUTPUT_PATTERN = /^\s*\**Only gate output missing:\**\s*yes\b/im;
const ONLY_GATE_OUTPUT_LINE_PATTERN = /^\s*\**Only gate output missing:/i;
const STEP_LABELS: Record<StepRole, string> = { plan: "Plan", dev: "Develop", review: "Review" };
const FIXABLE_DIAGNOSES: ReadonlySet<FailureKind> = new Set(["code", "conflict"]);
const PERSON_ONLY_KINDS: ReadonlySet<FailureKind> = new Set(["permission", "spec"]);
const FAILURE_RULES = [
  "Classify with exactly these rules:",
  "- code: the task's own code or tests are wrong, and a developer with the tools listed for this repository can fix them.",
  "- conflict: merge conflict markers are left to resolve.",
  "- environment: a real service, data or setting the checks need is missing or unreachable on this machine (database, Redis, LLM gateway, docker, network, files outside the repository). A check that passes only against fake services, mocks of real infrastructure or a simulated environment does not count as done; when only a simulation passes, the verdict is environment.",
  "- permission: the work needs a command or tool the developer is not allowed to run. Name the exact command.",
  "- spec: the task asks for something contradictory, impossible or undecidable from the code. Name the conflicting requirements.",
].join("\n");
const DEFAULT_GOAL_ROUNDS = 8;
const STOPPED_BY_PERSON_SUMMARY = "Bạn đã dừng task này; không có lỗi nào. Bấm Resume để chạy tiếp từ bước đang dừng (các bước trước giữ nguyên), Pass → Done để mở pull request với phần đã làm, hoặc Delete task nếu không cần nữa.";
const MAX_AUTOMATIC_RETRIES = 3;
const RETRY_DELAY_MS = 15 * 60 * 1000;
const PERSON_ONLY_RETRIES = 1;
// What QC and the code review found, for work that starts over or is reopened: new code is reviewed
// again, and nothing is taken over from the review of the old code.
const FRESH_REVIEW = {
  proofChecks: [],
  suspectChanges: [],
  qcCarried: [],
  qcFinalPass: false,
  codeReviewRunId: null,
  codeReviewed: false,
  codeReviewBlocks: 0,
  reviewReturns: null,
  missingReports: { codeReview: 0, qc: 0 },
  isCodeUnreviewed: false,
} satisfies Partial<Task>;

const FRESH_PROGRESS = {
  ...FRESH_REVIEW,
  workflowName: "",
  steps: [],
  stepIndex: 0,
  reviewVerdict: null,
  checkRunId: null,
  readinessNote: null,
  reviewRound: 0,
  fixRunIds: [],
  commitTitle: null,
  landings: [],
  planRunIds: [],
  planPath: null,
  repoOrder: [],
  devRunIds: [],
  devStepIndex: 0,
  reviewRunId: null,
  reviewPath: null,
  revisionNote: null,
  reopenNote: null,
  needsPerson: null,
  isStoppedByPerson: false,
  decisions: [],
  criteria: [],
  personTodos: [],
  isChecking: false,
  verification: null,
  failureReason: null,
  isRetryable: false,
  isChecked: false,
  diagnosisCount: 0,
  diagnosisNote: null,
  recovery: null,
  isUnclear: false,
  failureKind: null,
  failureSummary: null,
  reviewSummary: null,
  passedSteps: [],
  archivedAt: null,
  stack: null,
  dependencyWait: null,
  interruption: null,
} satisfies Partial<Task>;
// What a task carries across every retry, diagnosis, rescue and start: none of these layers may
// reset it (docs/design/phase-3-finish-or-stop.md, 5.1).
const ANTI_STUCK_START = {
  spent: { rounds: 0, runs: 0, costUsd: 0, activeMs: 0, granted: 0 },
  budget: null,
  ledger: [],
  diagnosesUsed: 0,
  ladderStep: 0,
  stopKind: null,
  questions: [],
  claims: [],
  roundNote: null,
  todayCheck: null,
  pendingSnapshots: {},
  installedWorktrees: [],
  rescueAttempts: [],
  rescueFailures: 0,
  rescueGaveUp: null,
} satisfies Partial<Task>;
const MAX_RESCUE_ATTEMPTS_KEPT = 20;
const NO_RESCUE_GIVE_UP = { rescueGaveUp: null, rescueFailures: 0 } satisfies Partial<Task>;
const DEFAULT_RISK: TaskRisk = "medium";
const ENDED_STAGES: ReadonlySet<Task["stage"]> = new Set(["done", "rejected", "not-needed"]);
const SETTLED_PROGRESS = {
  failureKind: null,
  isRetryable: false,
  recovery: null,
  needsPerson: null,
  stopKind: null,
  nextAttemptAt: null,
  checkRunId: null,
  isChecking: false,
  isStoppedByPerson: false,
  interruption: null,
} satisfies Partial<Task>;
const WAITING_TO_CONTINUE_STAGES: ReadonlySet<Task["stage"]> = new Set(["backlog", "on-hold"]);
const STAGE_OF_RUN: Partial<Record<RunRole, Task["stage"]>> = { plan: "planning", dev: "developing", diagnose: "developing", review: "reviewing" };
const AGENT_STAGES: ReadonlySet<Task["stage"]> = new Set(["planning", "developing", "reviewing"]);
const STOPPED_BEFORE_RESTART = "A person stopped the task just before Agent Fleet restarted";
const NOT_CONTINUED = "Not started: the task did not go on with the agents that were cut off when Agent Fleet stopped";
const EDITABLE_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "needs-input", "failed"]);
const VERDICT_PATTERN = /^\s*\**Verdict:\s*(blocking|clear)\**\s*$/im;
const VERDICTS: Record<string, ReviewVerdict> = { blocking: "blocking", clear: "clear" };

const orderSchema = z.object({ order: z.array(z.array(z.string().min(1)).min(1)).min(1) });

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return null;
    throw error;
  }
}

// Only the names of the variables reach a prompt; the values stay in the repository's .env, which
// agents may not read but the code they run loads like the app does.
export function describeTestAccounts(repository: string, accounts: readonly TestAccount[]): string {
  if (accounts.length === 0) return "";
  return [
    `Test accounts for ${repository} are ready in its .env. Never read .env and never print these values; load them in your script the way the app loads its settings:`,
    ...accounts.map((account) => `- ${account.who}: login \`${account.loginEnv}\`, password \`${account.passwordEnv}\``),
    "To act as one of them, sign in inside your script through the product's real sign-in API (find it in the code) and use the token it returns. A case that needs one of these signed-in roles is never work for a person: check it yourself.",
  ].join("\n");
}

function describeRepositories(projects: readonly Project[]): string {
  return projects.map((project) => `- ${project.name}: ${project.repoPath}`).join("\n");
}

function describeAgent(agent: AgentProfile, sharedSkills: readonly string[]): string {
  const lines: string[] = [];
  const ownSkills = agent.skills.filter((skill) => !sharedSkills.includes(skill));
  if (sharedSkills.length > 0) {
    lines.push(`Workspace skills every agent here follows: ${sharedSkills.join(", ")}. Invoke each with the Skill tool before you start and keep to its rules.`);
  }
  if (ownSkills.length > 0) {
    lines.push(`Your skills are: ${ownSkills.join(", ")}. Before doing the work, invoke the skill that fits this step with the Skill tool and follow it; the paths and rules in this prompt override the skill's defaults.`);
  }
  if (agent.commandAllowlist.includes(ANY_COMMAND)) lines.push(describeAnyCommand());
  else if (agent.commandAllowlist.length > 0) {
    lines.push(
      `These shell commands are pre-approved for you: ${agent.commandAllowlist.map((command) => `\`${command}\``).join(", ")}. Any other command goes through Claude Code's safety check, like in a terminal.`,
    );
  }
  lines.push(`To delete a file in your worktree, run \`${REMOVE_FILE_COMMAND} <path>\`: Claude Code's safety check refuses rm, del and unlink.`);
  if (agent.instructions) lines.push(`Instructions for you as ${agent.name}:\n${agent.instructions}`);
  return lines.join("\n");
}

const DECIDED_BY: Record<TaskDecision["by"], string> = { person: "the task's owner", "rescue-worker": "the Task Rescue Worker", evaluator: "the reviewer", planner: "the planner" };

export function canGiveUpRescueOf(task: Task): boolean {
  return task.stage === "failed" && !task.isStoppedByPerson && !task.isRetryable;
}

export function manualChecksOf(...texts: string[]): string[] {
  const lines: string[] = [];
  for (const text of texts) {
    const match = MANUAL_CHECKS_HEADING.exec(text);
    if (!match) continue;
    let found = 0;
    for (const line of text.slice(match.index + match[0].length).split(/\r?\n/).slice(1)) {
      if (!line.trim() && found > 0) break;
      if (/^\s*#/.test(line) || /^\S.*:\s*$/.test(line) || /^(Summary|Verdict|Refs|Liên quan)\b/i.test(line.replace(/^\**/, ""))) break;
      const item = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(line)?.[1]?.trim();
      if (item) found += 1;
      if (item && !isNothingToDo(item) && !lines.includes(item)) lines.push(item);
    }
  }
  return lines;
}

function describeDecisions(task: Task): string {
  if (task.decisions.length === 0) return "";
  const lines = task.decisions.map((decision) => `- by ${DECIDED_BY[decision.by]}: ${decision.note}`);
  return `Decisions taken after this task stopped. Follow them; where they contradict the task or the goal, the decision wins:\n${lines.join("\n")}`;
}

function describeAssumptions(task: Task): string {
  const assumed = task.questions.filter((question) => question.status === "assumed");
  if (assumed.length === 0) return "";
  return `Where the task said nothing, the developer chose:\n${assumed.map(({ question, assumed: choice }) => `- ${question} → ${choice}`).join("\n")}\nJudge each one yourself, nobody else will: block when a choice contradicts the task or would surprise its owner in a harmful way. A choice you would merely have made differently is not a finding.`;
}

function describeRerunCommands(task: Task): string {
  const commands = task.reviewReturns?.commands ?? [];
  if (commands.length === 0) return "";
  return `These commands show the problems. Run each one from the worktree before you change anything and see it fail, fix the cause, then run it again: Agent Fleet runs those it can itself on your work and sends it straight back while one fails. Fix the whole kind of problem, not the inputs in the report: the next review tries others.\n${commands.map((command) => `- \`${command}\``).join("\n")}`;
}

function describeConflictMerge(task: Task): string {
  const base = task.fixesPullRequest?.mergeBase;
  if (!base) return "";
  return `Before you started, agent-fleet merged origin/${base} into this worktree to bring the pull request up to date, and the merge left conflict markers (<<<<<<<, =======, >>>>>>>). Find every file that still has them with the Grep tool, resolve each conflict so both sides keep working, and leave no marker behind. Do not drop the other side's changes. Agent Fleet already staged these files and commits the merge itself, so what git reports about the merge is never part of the proof: no marker left and the checks passing are.`;
}

function describeReopen(task: Task): string {
  if (!task.reopenNote) return "";
  const pullRequest = task.fixesPullRequest ? ` The pull request ${task.fixesPullRequest.url} already holds the earlier work, and this worktree starts at the tip of its branch \`${task.fixesPullRequest.branch}\`.` : "";
  return `This task was marked done, then a person reopened it because:\n${task.reopenNote}\n${pullRequest} Do what the note asks, build on the earlier work rather than starting over, and keep everything that already works.`;
}

function describeFeatureWorktree(task: Task): string {
  if (!task.integrationBranch) return "";
  return `This worktree is the feature's integration branch \`${task.integrationBranch}\`, checked out at its tip with every part merged in. Running the checks here is running them on that branch. Fix whatever breaks when the parts work together, and say in your final message that the checks ran on \`${task.integrationBranch}\` in this worktree.`;
}

function summarizeDiagnosis(report: string): string {
  const lines = report
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#") && !DIAGNOSIS_PATTERN.test(line) && !NEEDED_PATTERN.test(line) && !SUMMARY_PATTERN.test(line) && !ONLY_GATE_OUTPUT_LINE_PATTERN.test(line));
  const text = lines.join(" ");
  return text.length <= DIAGNOSIS_SUMMARY_LENGTH ? text : `${text.slice(0, DIAGNOSIS_SUMMARY_LENGTH)}…`;
}

function openPullRequestToReopen(task: Task): { url: string; branch: string } {
  const merged = task.landings.find((landing) => landing.state === "merged" && landing.prUrl !== null);
  if (merged) throw new TaskError(`The pull request ${merged.prUrl} is already merged, so the task cannot be reopened; create a new task for what is still missing`);
  const open = task.landings.filter((landing) => landing.state === "open" && landing.prUrl !== null);
  const [pullRequest] = open;
  if (!pullRequest?.prUrl) throw new TaskError(`Task ${task.id} has no open pull request to add the work to; create a new task for what is still missing`);
  if (open.length > 1 || pullRequest.projectId !== task.homeProjectId) {
    throw new TaskError(`Task ${task.id} has pull requests in several repositories; only a task with one pull request in its main repository can be reopened`);
  }
  return { url: pullRequest.prUrl, branch: pullRequest.branch };
}

function listItems(section: string): string[] {
  return section
    .split(/\r?\n/)
    .map((line) => /^\s*[-*]\s+(.+)$/.exec(line)?.[1]?.trim() ?? "")
    .filter(Boolean);
}

function sectionItems(plan: string, pattern: RegExp): string[] {
  return listItems(pattern.exec(plan)?.[1] ?? "").filter((item) => !NONE_ITEM_PATTERN.test(item.replace(/^\**/, "")) && !isNothingToDo(item));
}

export function planDecisionsOf(plan: string): string[] {
  return sectionItems(plan, PLAN_DECISIONS_PATTERN);
}

export function planCriteriaOf(plan: string): string[] {
  return sectionItems(plan, PLAN_CRITERIA_PATTERN);
}

export function personTodosOf(text: string): string[] {
  return listItems(sectionOf(text, PERSON_TODO_HEADING_PATTERN) ?? "").filter((item) => !NONE_ITEM_PATTERN.test(personTodoText(item).replace(/^\**/, "")) && !isNothingToDo(item));
}

function todoSection(heading: string, intro: string, items: readonly string[], marker = ""): string {
  if (items.length === 0) return "";
  return `${heading}\n\n${intro}\n\n${items.map((item) => `- ${marker}${item}`).join("\n")}\n\n`;
}

export function readReviewVerdict(review: string): ReviewVerdict | null {
  const word = VERDICT_PATTERN.exec(review)?.[1]?.toLowerCase() ?? "";
  return VERDICTS[word] ?? null;
}

function invalidDraftGapOf({ goal, acceptance }: TaskDraft, message: string): HandoverGap {
  const scripts = goal ? unacceptedScripts(goal.condition, acceptance ?? []) : [];
  const gap = handoverGapOf({ code: "spec", detail: message, items: [message] });
  if (scripts.length === 0) return { ...gap, reason: `nội dung task không hợp lệ: ${message}` };
  return { ...gap, reason: `goal của task đo kết quả bằng ${scripts.map((script) => `\`${script}\``).join(", ")} mà không có lệnh nghiệm thu nào chạy nó`, todo: "sửa task: thêm lệnh nghiệm thu chạy script đó, hoặc bỏ nó khỏi goal" };
}

function wasRoundCutOff({ interruption, recovery, fixRunIds }: Task): boolean {
  if (!interruption) return false;
  return recovery ? recovery.runId === null : fixRunIds.length > 0;
}

export class TaskCoordinator {
  private readonly host: TaskHost;
  private readonly tasksRoot: string;
  private readonly tasks: Map<string, Task>;
  private readonly summarizing = new Set<string>();
  private readonly summarizedReasons = new Map<string, string>();
  private readonly describing = new Set<string>();
  private readonly triedDescriptions = new Map<string, string>();
  private isFillingDescriptions = false;
  private readonly triedCardNotes = new Map<string, TaskCardNote>();
  private cardSummaries: Promise<void> = Promise.resolve();
  private readonly spentRuns = new Set<string>();
  private readonly probing = new Set<string>();

  constructor(host: TaskHost, tasksRoot: string, tasks: readonly Task[]) {
    this.host = host;
    this.tasksRoot = tasksRoot;
    // Tasks saved before phase 3 lack its fields; they start from nothing spent.
    this.tasks = new Map(tasks.map((task) => [task.id, { ...ANTI_STUCK_START, ...task }]));
  }

  listTasks(): Task[] {
    return [...this.tasks.values()];
  }

  markInterruptedTasks(leftRunningRunIds: readonly string[]): void {
    this.requeueInterruptedTasks(leftRunningRunIds.filter((runId) => this.host.requireRun(runId).status === "interrupted"));
    for (const runId of leftRunningRunIds) this.countUnlessContinued(this.host.requireRun(runId));
  }

  private countUnlessContinued(run: Run): void {
    const task = this.tasks.get(run.taskId ?? "");
    if (task && !task.interruption?.runIds.includes(run.id)) this.addSpending(task.id, run);
  }

  private requeueInterruptedTasks(cutOffRunIds: readonly string[]): void {
    for (const task of this.tasks.values()) {
      if (task.stage === "needs-input") {
        this.park(task.id, task.readinessNote ?? "The task needed more information");
        continue;
      }
      if (task.stage === "checking" && task.checkRunId && this.host.requireRun(task.checkRunId).status === "stopped") {
        this.park(task.id, STOPPED_BEFORE_RESTART);
        continue;
      }
      if (task.stage === "checking" && !(task.checkRunId && ["queued", "running"].includes(this.host.requireRun(task.checkRunId).status))) {
        this.update(task.id, { stage: "backlog", checkRunId: null, isChecked: false });
        continue;
      }
      if (task.stage === "on-hold" && task.checkRunId && !["queued", "running"].includes(this.host.requireRun(task.checkRunId).status)) {
        this.update(task.id, { checkRunId: null });
        continue;
      }
      const isWaitingOnAgent = task.stage === "planning" || task.stage === "developing" || task.stage === "reviewing";
      const recoveryRunId = task.recovery?.runId ?? "";
      const isRecoveryWaiting = recoveryRunId.length > 0 && ["queued", "running"].includes(this.host.requireRun(recoveryRunId).status);
      if (task.recovery && !isRecoveryWaiting && !isWaitingOnAgent) this.update(task.id, { recovery: null });
      if (!isWaitingOnAgent) continue;
      const currentRuns = this.currentRunsOf(task);
      const waitsForItsRuns = task.recovery !== null || task.stepIndex < task.steps.length;
      if (waitsForItsRuns && currentRuns.some((run) => run.status === "stopped")) {
        this.cancelQueuedRunsOf(task, STOPPED_BEFORE_RESTART);
        this.stopByPerson(task.id, STOPPED_BEFORE_RESTART);
        continue;
      }
      const runIds = currentRuns.filter((run) => cutOffRunIds.includes(run.id)).map((run) => run.id);
      const hasActiveRun = currentRuns.some((run) => run.status === "queued" || run.status === "running");
      if (hasActiveRun && runIds.length === 0) continue;
      this.requeueAtCurrentStep(task.id);
      this.update(task.id, { interruption: { at: this.host.now().toISOString(), runIds } });
    }
  }

  private cancelQueuedRunsOf(task: Task, reason: string): void {
    const runIds = [...task.planRunIds, ...task.devRunIds, ...task.fixRunIds, task.reviewRunId, task.codeReviewRunId, task.recovery?.runId];
    for (const runId of new Set(runIds)) {
      if (!runId || this.host.requireRun(runId).status !== "queued") continue;
      this.host.cancelQueuedRun(runId, reason);
      this.addSpending(task.id, this.host.requireRun(runId));
    }
  }

  private settleInterruption(task: Task, runIds: readonly string[]): void {
    this.cancelQueuedRunsOf(task, NOT_CONTINUED);
    for (const runId of runIds) this.addSpending(task.id, this.host.requireRun(runId));
  }

  private currentRunsOf(task: Task): Run[] {
    const runsOf = (runIds: readonly (string | null | undefined)[]) => runIds.flatMap((runId) => (runId ? [this.host.requireRun(runId)] : []));
    if (task.recovery?.runId) return runsOf([task.recovery.runId]);
    if (task.stage === "planning") return runsOf([task.planRunIds.at(-1)]);
    if (task.stage === "developing") return runsOf(task.fixRunIds.length > 0 ? task.fixRunIds : task.devRunIds);
    return runsOf([task.reviewRunId, task.codeReviewRunId])
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
      .slice(-1);
  }

  private async continueInterruptedRuns(taskId: string, runIds: readonly string[]): Promise<void> {
    if (!this.host.areAgentsStopped(runIds)) return;
    for (const runId of runIds) {
      const blocker = resumeBlocker(this.host.requireRun(runId), this.host.isWorktreePresent(runId));
      if (blocker) this.replaceRun(taskId, runId, blocker);
      else this.host.queueResume(runId);
    }
    const [role] = runIds.map((runId) => this.host.requireRun(runId).role);
    this.update(taskId, { stage: (role && STAGE_OF_RUN[role]) ?? "developing", interruption: null });
    await this.host.persist();
    this.host.startQueuedRuns();
  }

  replaceFailedResume(runId: string, reason: string): boolean {
    const taskId = this.host.requireRun(runId).taskId ?? "";
    const task = this.tasks.get(taskId);
    if (!task || !AGENT_STAGES.has(task.stage) || !this.currentRunsOf(task).some((run) => run.id === runId)) return false;
    this.replaceRun(taskId, runId, reason);
    return true;
  }

  private replaceRun(taskId: string, runId: string, reason: string): void {
    const old = this.host.requireRun(runId);
    const repository = this.host.requireProject(old.projectId).name;
    const { ledger, pendingSnapshots } = this.requireTask(taskId);
    const lastSnapshot = pendingSnapshots[repository] ?? ledger.findLast((round) => round.snapshots[repository])?.snapshots[repository] ?? null;
    const replacement = this.host.queueReplacement(runId, reason, lastSnapshot);
    this.addSpending(taskId, old);
    const task = this.requireTask(taskId);
    const swap = (candidate: string) => (candidate === runId ? replacement.id : candidate);
    const swapOptional = (candidate: string | null | undefined) => (candidate ? swap(candidate) : null);
    this.update(taskId, {
      spent: { ...task.spent, runs: task.spent.runs + 1 },
      planRunIds: task.planRunIds.map(swap),
      devRunIds: task.devRunIds.map(swap),
      fixRunIds: task.fixRunIds.map(swap),
      reviewRunId: swapOptional(task.reviewRunId),
      codeReviewRunId: swapOptional(task.codeReviewRunId),
      recovery: task.recovery ? { ...task.recovery, runId: swapOptional(task.recovery.runId) } : null,
    });
  }

  private takeBackInterruptedRound(taskId: string): void {
    const { spent } = this.requireTask(taskId);
    this.update(taskId, { spent: { ...spent, rounds: Math.max(0, spent.rounds - 1) } });
  }

  async createTask(input: NewTask): Promise<Task> {
    this.host.requireProject(input.homeProjectId);
    const { hold, fixesPullRequest, followsPullRequest, isCheckedLater = false, checked, budget = null, ...fields } = input;
    const draft = this.validateDraft(fields, null);
    this.assertValidParent(draft.parentId, input.homeProjectId, null);
    if (!hold) this.assertNoHeldDependency(draft.dependsOn);
    const createdAt = this.host.now().toISOString();
    const task: Task = {
      id: this.host.createId(),
      homeProjectId: input.homeProjectId,
      ...draft,
      acceptance: draft.acceptance ?? [],
      ...FRESH_PROGRESS,
      ...ANTI_STUCK_START,
      budget,
      stage: "on-hold",
      source: input.source,
      fixesPullRequest: fixesPullRequest ?? null,
      followsPullRequest: followsPullRequest ?? null,
      closure: null,
      descriptionSummary: null,
      preChecked: checked ?? null,
      retryCount: 0,
      isHeld: false,
      createdAt,
      updatedAt: createdAt,
    };
    this.tasks.set(task.id, task);
    this.linkToParent(task.id, null, task.parentId);
    this.host.notifyTask(task);
    await mkdir(this.taskDirectory(task.id), { recursive: true });
    await this.host.persist();
    this.update(task.id, { isHeld: hold });
    if (isCheckedLater) await this.host.persist();
    else await this.check(task.id);
    return this.requireTask(task.id);
  }

  private async check(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const supervisor = this.host.supervisorAgent();
    const restingStage = task.isHeld ? "on-hold" : "backlog";
    const isFeature = task.integrationBranch !== null;
    this.update(taskId, { stage: restingStage, isChecked: isFeature, checkRunId: null });
    await this.host.persist();
    if (isFeature) return;
    if (task.preChecked) {
      await this.finishPreCheckedIntake(taskId, task.preChecked);
      return;
    }
    if (!supervisor) {
      await this.runIntakeChecks(taskId);
      if (this.requireTask(taskId).stopKind === null) this.update(taskId, { isChecked: true });
      await this.host.persist();
      return;
    }
    try {
      await this.startReadinessCheck(taskId, supervisor);
    } catch (error) {
      this.host.reportError(`Could not check task ${taskId} yet; it is checked when it is started or its turn comes`, error);
    }
  }

  private isCheckRunning(task: Task): boolean {
    if (this.probing.has(task.id)) return true;
    return task.checkRunId !== null && ["queued", "running"].includes(this.host.requireRun(task.checkRunId).status);
  }

  async updateTask(taskId: string, draft: TaskDraft, fixesPullRequest?: Task["fixesPullRequest"]): Promise<Task> {
    const task = this.requireTask(taskId);
    if (!EDITABLE_STAGES.has(task.stage)) throw new TaskError(`Task ${taskId} is ${task.stage}; only tasks On hold, in the backlog, waiting for input or Stopped can be edited`);
    const validated = this.validateDraft(draft, taskId);
    this.assertValidParent(validated.parentId, task.homeProjectId, taskId);
    if (task.integrationBranch && !validated.integrationBranch) throw new TaskError("A parent task keeps its integration branch");
    if (task.stage === "backlog") this.assertNoHeldDependency(validated.dependsOn);
    const children = this.listTasks().filter((candidate) => candidate.parentId === taskId).map((child) => child.id);
    const dependsOn = validated.integrationBranch ? [...new Set([...validated.dependsOn, ...children])] : validated.dependsOn;
    const isWaitingForInput = task.stage === "needs-input";
    if (wasRoundCutOff(task)) this.takeBackInterruptedRound(taskId);
    const isStoppedAtIntake = task.stage === "failed" && task.devRunIds.length === 0 && task.stopKind !== null && INTAKE_STOP_KINDS.has(task.stopKind);
    const next = this.update(taskId, { ...validated, dependsOn, ...(fixesPullRequest ? { fixesPullRequest } : {}), isChecked: false, preChecked: null, interruption: null, ...NO_RESCUE_GIVE_UP, ...(isWaitingForInput ? { readinessNote: null } : {}) });
    this.linkToParent(taskId, task.parentId, validated.parentId);
    await this.host.persist();
    // The author fixed a task stopped at intake: it goes through intake again on its own.
    if (isStoppedAtIntake) return (await this.startTogether([taskId]))[0] ?? this.requireTask(taskId);
    if (!isWaitingForInput && next.stage !== "backlog" && next.stage !== "on-hold") return next;
    await this.check(taskId);
    return this.requireTask(taskId);
  }

  removeTask(taskId: string): void {
    const task = this.requireTask(taskId);
    if (this.listTasks().some((candidate) => candidate.parentId === taskId)) throw new TaskError(`Task ${taskId} still has sub-tasks; delete or move them first`);
    this.linkToParent(taskId, task.parentId, null);
    this.tasks.delete(taskId);
    this.triedCardNotes.delete(taskId);
    this.triedDescriptions.delete(taskId);
  }

  private assertValidParent(parentId: string | null, homeProjectId: string, taskId: string | null): void {
    if (!parentId) return;
    const parent = this.tasks.get(parentId);
    if (!parent) throw new TaskError(`Unknown parent task ${parentId}`);
    if (parentId === taskId) throw new TaskError("A task cannot be its own parent");
    if (!parent.integrationBranch) throw new TaskError(`Task ${parentId} has no integration branch, so it cannot hold sub-tasks`);
    if (parent.homeProjectId !== homeProjectId) throw new TaskError("A sub-task must live in the same repository as its parent");
    const isAlreadyChild = taskId !== null && this.tasks.get(taskId)?.parentId === parentId;
    if (!isAlreadyChild && !PARENT_OPEN_STAGES.has(parent.stage)) throw new TaskError(`The parent task is ${parent.stage}; sub-tasks can only be added before it starts`);
  }

  private linkToParent(childId: string, previousParentId: string | null, parentId: string | null): void {
    if (previousParentId && previousParentId !== parentId && this.tasks.has(previousParentId)) {
      const previous = this.requireTask(previousParentId);
      this.update(previousParentId, { dependsOn: previous.dependsOn.filter((dependencyId) => dependencyId !== childId) });
    }
    if (!parentId) return;
    const parent = this.requireTask(parentId);
    if (!parent.dependsOn.includes(childId)) this.update(parentId, { dependsOn: [...parent.dependsOn, childId] });
  }

  async startTogether(taskIds: readonly string[]): Promise<Task[]> {
    const group = new Set(taskIds);
    const members = [...group].map((taskId) => this.requireRestartable(taskId));
    const missing = members.flatMap((task) => task.dependsOn.filter((dependencyId) => !group.has(dependencyId) && this.tasks.get(dependencyId)?.stage === "on-hold"));
    if (missing.length > 0) throw new TaskError(`Start these together, because the tasks depend on them: ${this.titlesOf(missing)}`);
    const returned = await this.returnFromClosedBases(members);
    for (const task of members) {
      if (returned.has(task.id)) continue;
      // A task stopped at intake goes through intake again, so the gate sees what the person fixed.
      const isStoppedAtIntake = task.stage === "failed" && task.devRunIds.length === 0 && task.stopKind !== null && INTAKE_STOP_KINDS.has(task.stopKind);
      this.continueAfterEarlyStop(task.id);
      if (isStoppedAtIntake) {
        this.update(task.id, { stage: "backlog", isHeld: false, isChecked: false, failureReason: null, failureSummary: null, failureKind: null, isRetryable: false, needsPerson: null, isStoppedByPerson: false });
        await this.check(task.id);
        continue;
      }
      if (task.steps.length > 0 && !task.interruption?.runIds.length) this.update(task.id, { diagnosisCount: 0, recovery: null, failureKind: null });
      if (task.stage === "failed" && task.steps.length > 0) this.update(task.id, { stage: "backlog", isHeld: false, isChecked: true, failureReason: null, failureSummary: null, isRetryable: false, needsPerson: null, isStoppedByPerson: false });
      else if (task.isChecked) this.update(task.id, { stage: "backlog", isHeld: false });
      else if (this.isCheckRunning(task)) this.update(task.id, { stage: "checking", isHeld: false });
      else {
        this.update(task.id, { isHeld: false });
        await this.check(task.id);
      }
    }
    await this.host.persist();
    return members.map((task) => this.requireTask(task.id));
  }

  private async returnFromClosedBases(members: readonly Task[]): Promise<Set<string>> {
    const stopped = members.filter((task) => task.stack?.closedAt);
    const landingsById = new Map<string, TaskLanding[]>();
    for (const task of stopped) landingsById.set(task.id, await this.landingsWithBaseBack(task));
    const returned = new Set<string>();
    for (const [taskId, landings] of landingsById) {
      const { stack, stepIndex, steps } = this.requireTask(taskId);
      if (stack) this.update(taskId, { stack: { ...stack, closedAt: null }, landings });
      const isOnlyWaitingToMerge = stepIndex >= steps.length && landings.some((landing) => landing.state === "open");
      if (!isOnlyWaitingToMerge) continue;
      this.update(taskId, { ...SETTLED_PROGRESS, stage: "done", failureReason: null, failureSummary: null, isHeld: false });
      returned.add(taskId);
    }
    return returned;
  }

  private async landingsWithBaseBack(task: Task): Promise<TaskLanding[]> {
    const standing = await this.host.stackStandingOf(task);
    if (standing.kind === "closed") {
      const reason = this.closedBaseReasonOf(task, standing.missingWork);
      this.update(task.id, { needsPerson: reason, failureReason: reason, failureSummary: reason });
      await this.host.persist();
      throw new TaskError(reason);
    }
    return Promise.all(
      task.landings.map(async (landing) => {
        if (landing.state !== "closed" || !landing.prUrl) return landing;
        const state = await this.host.pullRequestState(landing.projectId, landing.prUrl);
        if (state === "CLOSED") throw new TaskError(`Pull request ${landing.prUrl} của task này vẫn đang đóng. Mở lại nó trên GitHub rồi bấm Resume, hoặc bỏ task này.`);
        return { ...landing, state: state === "MERGED" ? ("merged" as const) : ("open" as const), settledAt: null };
      }),
    );
  }

  private closedBaseReasonOf(task: Task, missingWork: MissingWork | null): string {
    const ownUrlIn = (state: TaskLanding["state"]) => task.landings.find((landing) => landing.state === state && landing.prUrl !== null)?.prUrl ?? null;
    const closedUrl = task.stack?.prUrl ?? "";
    const earlier = this.tasks.get(task.stack?.taskId ?? "");
    const doneUrl = task.stack ? pullRequestInAnotherRepository(earlier, task.stack) : null;
    if (earlier && doneUrl && !missingWork?.isEarlierMerged) return doneInAnotherRepositoryReason({ closedUrl, earlierTitle: earlier.title, doneUrl, ownOpenUrl: ownUrlIn("open"), ownClosedUrl: ownUrlIn("closed") });
    if (earlier?.closure && missingWork) return workNotOnTargetReason({ earlierUrl: closedUrl, earlierTitle: earlier.title, reference: earlier.closure.reference, missingWork, ownClosedUrl: ownUrlIn("closed") });
    return closedBaseReason(closedUrl, earlier?.title ?? null, ownUrlIn("closed"));
  }

  async stopForClosedBase(taskId: string, missingWork: MissingWork | null): Promise<void> {
    const task = this.requireTask(taskId);
    if (!task.stack) return;
    const reason = this.closedBaseReasonOf(task, missingWork);
    this.update(taskId, {
      stage: "failed",
      stack: { ...task.stack, closedAt: this.host.now().toISOString() },
      needsPerson: reason,
      failureReason: reason,
      failureSummary: reason,
      isStoppedByPerson: true,
      isRetryable: false,
      nextAttemptAt: null,
      recovery: null,
      failureKind: null,
      isChecking: false,
    });
    await this.host.persist();
  }

  async setStack(taskId: string, stack: TaskStack | null): Promise<void> {
    this.update(taskId, { stack });
    await this.host.persist();
  }

  async recordMove(taskId: string, { stack, url, pushedHead }: { stack: TaskStack | null; url: string; pushedHead: string | null }): Promise<void> {
    const at = this.host.now().toISOString();
    const landings = this.requireTask(taskId).landings.map((landing): TaskLanding => {
      if (landing.prUrl !== url) return landing;
      const pullRequest: LandingPullRequest | null = landing.pullRequest ? { ...landing.pullRequest, mergeable: "UNKNOWN", checks: "pending", failingChecks: [], checkedAt: at } : null;
      return { ...landing, agentHead: pushedHead ?? landing.agentHead, note: stack ? `Waits for ${stack.prUrl} to merge first` : personWaitingNote(pullRequest?.setupTodos.length ?? 0), pullRequest };
    });
    this.update(taskId, { stack, landings });
    await this.host.persist();
  }

  // The PR Reviewer Worker pushed a merge of the base branch. When the head before it was not Agent
  // Fleet's, a person had added commits, and the pull request keeps counting as changed by a person.
  async recordBaseUpdate(url: string, { previousHead, head }: { previousHead: string; head: string }): Promise<void> {
    const landings = this.listTasks().flatMap((task) => task.landings);
    const branch = landings.find((landing) => landing.prUrl === url);
    if (!branch || !landings.some((landing) => landing.projectId === branch.projectId && landing.branch === branch.branch && landing.agentHead === previousHead)) return;
    for (const task of this.listTasks().filter((candidate) => candidate.landings.some((landing) => landing.prUrl === url))) {
      this.update(task.id, { landings: task.landings.map((landing) => (landing.prUrl === url ? { ...landing, agentHead: head } : landing)) });
    }
    await this.host.persist();
  }

  async recordAutoMerge(taskId: string, url: string): Promise<void> {
    const landings = this.requireTask(taskId).landings.map((landing) => (landing.prUrl === url ? { ...landing, autoMerge: true, note: "Merges by itself once CI passes" } : landing));
    this.update(taskId, { landings });
    await this.host.persist();
  }

  async recordDependencyWaits(): Promise<void> {
    const context = this.host.dependencyContext();
    const changed = this.listTasks().flatMap((task) => {
      const dependencyWait = WAITING_STAGES.has(task.stage) ? dependencyGateOf(task, this.tasks, context).wait : null;
      return JSON.stringify(dependencyWait) === JSON.stringify(task.dependencyWait) ? [] : [{ ...task, dependencyWait }];
    });
    for (const task of changed) this.saveWithoutActivity(task);
    if (changed.length > 0) await this.host.persist();
  }

  async holdTogether(taskIds: readonly string[]): Promise<Task[]> {
    const group = new Set(taskIds);
    for (const taskId of taskIds) {
      if (!this.requireTask(taskId).integrationBranch) continue;
      for (const part of this.listTasks().filter((candidate) => candidate.parentId === taskId)) {
        if (part.stage === "backlog") group.add(part.id);
        if (part.stage === "checking") this.update(part.id, { isHeld: true });
      }
    }
    const members = [...group].map((taskId) => this.requireStage(taskId, "backlog"));
    const missing = this.listTasks()
      .filter((candidate) => candidate.stage === "backlog" && !candidate.integrationBranch && !group.has(candidate.id) && candidate.dependsOn.some((dependencyId) => group.has(dependencyId)))
      .map((candidate) => candidate.id);
    if (missing.length > 0) throw new TaskError(`Put these on hold too, because they depend on the tasks: ${this.titlesOf(missing)}`);
    const held = members.map((task) => this.update(task.id, { stage: "on-hold", isHeld: true }));
    await this.host.persist();
    return held;
  }

  private assertNoHeldDependency(dependsOn: readonly string[]): void {
    const held = dependsOn.filter((dependencyId) => this.tasks.get(dependencyId)?.stage === "on-hold");
    if (held.length > 0) throw new TaskError(`It depends on tasks that are On hold (${this.titlesOf(held)}): hold this task too, or start those first`);
  }

  private requireRestartable(taskId: string): Task {
    const task = this.requireTask(taskId);
    if (task.stage !== "on-hold" && task.stage !== "failed") throw new TaskError(`Task ${taskId} is ${task.stage}; only tasks On hold or Stopped can be started`);
    return task;
  }

  private titlesOf(taskIds: readonly string[]): string {
    return [...new Set(taskIds)].map((taskId) => `"${this.tasks.get(taskId)?.title ?? taskId}"`).join(", ");
  }

  async fillMissingSummaries(): Promise<void> {
    const missing = this.listTasks().filter(
      (task) => task.stage === "failed" && task.failureReason && !task.failureSummary && !this.summarizing.has(task.id) && this.summarizedReasons.get(task.id) !== task.failureReason,
    );
    for (const task of missing) {
      const reason = task.failureReason ?? "";
      this.summarizing.add(task.id);
      this.summarizedReasons.set(task.id, reason);
      try {
        const summary = await this.host.summarizePlainly({ title: task.title, needsPerson: !task.isRetryable, report: reason });
        const current = this.tasks.get(task.id);
        if (summary && current?.stage === "failed" && current.failureReason === reason && !current.failureSummary) {
          this.update(task.id, { failureSummary: summary });
          await this.host.persist();
        }
      } catch (error) {
        this.host.reportError(`Could not summarize why task ${task.id} stopped`, error);
      } finally {
        this.summarizing.delete(task.id);
      }
    }
  }

  async fillDescriptionSummaries(): Promise<void> {
    if (this.isFillingDescriptions) return;
    this.isFillingDescriptions = true;
    try {
      for (let task = this.nextTaskToDescribe(); task; task = this.nextTaskToDescribe()) await this.summarizeDescriptionOf(task.id);
    } finally {
      this.isFillingDescriptions = false;
    }
  }

  private nextTaskToDescribe(): Task | undefined {
    return this.listTasks().find((task) => !ENDED_STAGES.has(task.stage) && this.lacksSummary(task) && this.triedDescriptions.get(task.id) !== task.description);
  }

  private lacksSummary(task: Task): boolean {
    return !task.descriptionSummary && !this.describing.has(task.id) && task.description.trim() !== "" && writtenSummaryOf(task.description) === null;
  }

  async summarizeDescriptionOf(taskId: string): Promise<void> {
    const task = this.tasks.get(taskId);
    if (!task || !this.lacksSummary(task)) return;
    const { title, description } = task;
    this.describing.add(taskId);
    this.triedDescriptions.set(taskId, description);
    try {
      const summary = await this.host.summarizeDescription({ title, description });
      const current = this.tasks.get(taskId);
      if (!summary || current?.description !== description) return;
      this.saveWithoutActivity({ ...current, descriptionSummary: summary });
      await this.host.persist();
    } catch (error) {
      this.host.reportError(`Could not summarize what task ${taskId} does`, error);
    } finally {
      this.describing.delete(taskId);
    }
  }

  summarizeCardOf(taskId: string, note: TaskCardNote): Promise<void> {
    const task = this.tasks.get(taskId);
    const tried = this.triedCardNotes.get(taskId);
    const isKnown = (task?.cardSummary && isSameCardNote(task.cardSummary.note, note)) || (tried && isSameCardNote(tried, note));
    if (!task || isKnown) return Promise.resolve();
    this.triedCardNotes.set(taskId, note);
    this.cardSummaries = this.cardSummaries.then(() => this.writeCardSummary(taskId, note));
    return this.cardSummaries;
  }

  private async writeCardSummary(taskId: string, note: TaskCardNote): Promise<void> {
    const isStillWanted = () => this.tasks.has(taskId) && this.triedCardNotes.get(taskId) === note;
    const task = this.tasks.get(taskId);
    if (!task || !isStillWanted()) return;
    try {
      const summary = await this.host.summarizeCard({ title: task.title, note });
      const current = this.tasks.get(taskId);
      if (!summary || !current || !isStillWanted()) return;
      this.saveWithoutActivity({ ...current, cardSummary: { note, ...summary } });
      await this.host.persist();
    } catch (error) {
      this.host.reportError(`Could not summarize the card of task ${taskId}`, error);
    }
  }

  async noteRescue(taskId: string, { attempt, failures }: { attempt?: TaskRescueAttempt; failures: number }): Promise<void> {
    const task = this.requireTask(taskId);
    const rescueAttempts = [...(task.rescueAttempts ?? []), ...(attempt ? [attempt] : [])].slice(-MAX_RESCUE_ATTEMPTS_KEPT);
    this.saveWithoutActivity({ ...task, rescueAttempts, rescueFailures: failures });
    await this.host.persist();
  }

  async giveUpRescue(taskId: string, mark: TaskRescueGiveUp): Promise<boolean> {
    const task = this.tasks.get(taskId);
    if (!task || !canGiveUpRescueOf(task)) return false;
    this.saveWithoutActivity({ ...task, rescueGaveUp: mark });
    await this.host.persist();
    return true;
  }

  private saveWithoutActivity(task: Task): void {
    this.tasks.set(task.id, task);
    this.host.notifyTask(task);
  }

  async archive(taskIds: readonly string[]): Promise<Task[]> {
    for (const taskId of taskIds) this.requireStage(taskId, "done");
    const archivedAt = this.host.now().toISOString();
    const archived = taskIds.map((taskId) => this.update(taskId, { archivedAt }));
    await this.host.persist();
    return archived;
  }

  async unarchive(taskIds: readonly string[]): Promise<Task[]> {
    for (const taskId of taskIds) this.requireTask(taskId);
    const restored = taskIds.map((taskId) => this.update(taskId, { archivedAt: null }));
    await this.host.persist();
    return restored;
  }

  async passStoppedTask(taskId: string): Promise<Task> {
    const task = this.requireStage(taskId, "failed");
    if (task.steps.length === 0) throw new TaskError(`Task ${taskId} stopped before its workflow began, so there is nothing to pass; start it again instead`);
    const returned = await this.returnFromClosedBases([task]);
    if (returned.has(taskId)) {
      await this.host.persist();
      return this.requireTask(taskId);
    }
    const step = task.steps[task.stepIndex];
    const where = step ? `at the ${STEP_LABELS[step.role]} step, skipping the steps after it,` : "while opening the pull request";
    await this.landAsItIs(taskId, `Passed by a person ${where} after it stopped with: ${task.failureSummary ?? task.failureReason ?? "no reason recorded"}`, null);
    return this.requireTask(taskId);
  }

  // The Task Rescue Worker's last move: nobody is asked; the work done so far goes out as a pull
  // request whose "Cần người làm" box keeps it from merging until a person has looked.
  async landUnfinished(taskId: string, reason: string): Promise<boolean> {
    const task = this.requireStage(taskId, "failed");
    if (task.steps.length === 0 || task.devRunIds.length === 0) return false;
    const stopped = task.failureSummary ?? task.failureReason ?? "no reason recorded";
    await this.landAsItIs(taskId, `Task Rescue Worker opened it unfinished: ${reason} Last stop: ${stopped}`, `[before-merge] Task chưa xong hẳn: ${reason} Xem phần Tiêu chí hoàn thành, làm nốt hoặc đóng pull request này.`);
    return true;
  }

  private async landAsItIs(taskId: string, note: string, todo: string | null): Promise<void> {
    const task = this.requireTask(taskId);
    this.update(taskId, {
      stage: "developing",
      stepIndex: task.steps.length,
      fixRunIds: [],
      isHeld: false,
      isChecked: true,
      failureReason: null,
      failureSummary: null,
      failureKind: null,
      isRetryable: false,
      recovery: null,
      diagnosisCount: 0,
      needsPerson: null,
      stack: task.stack && { ...task.stack, closedAt: null },
      passedSteps: [...task.passedSteps, note],
      personTodos: todo ? mergePersonTodos(task.personTodos, [todo]) : task.personTodos,
    });
    await this.host.persist();
    await this.complete(taskId);
  }

  async reopen(taskId: string, note: string): Promise<Task> {
    const task = this.requireStage(taskId, "done");
    this.update(taskId, { reopenedAt: this.host.now().toISOString() });
    const reopenNote = note.trim();
    if (!reopenNote) throw new TaskError("Say what is still not done");
    const devStepIndex = task.steps.findIndex((step) => step.role === "dev");
    if (devStepIndex < 0) throw new TaskError(`Task ${taskId} has no Develop step to send it back to`);
    const pullRequest = openPullRequestToReopen(task);
    this.update(taskId, {
      stage: "developing",
      stepIndex: devStepIndex,
      repoOrder: [[task.homeProjectId]],
      devStepIndex: 0,
      devRunIds: [],
      fixRunIds: [],
      reviewRound: 0,
      reviewRunId: null,
      reviewVerdict: null,
      reviewSummary: null,
      recovery: null,
      diagnosisCount: 0,
      diagnosisNote: null,
      failureKind: null,
      failureReason: null,
      failureSummary: null,
      archivedAt: null,
      isHeld: false,
      isChecked: true,
      reopenNote,
      fixesPullRequest: { url: pullRequest.url, branch: pullRequest.branch, mergeBase: null },
      // Reopening is new work a person asked for: a fresh budget and ladder.
      stopKind: null,
      ladderStep: 0,
      spent: { ...task.spent, granted: task.spent.granted + Math.max(0, task.spent.rounds - task.spent.granted) },
      ...FRESH_REVIEW,
    });
    await this.host.persist();
    await this.startDevStep(taskId);
    return this.requireTask(taskId);
  }

  async resubmit(taskId: string): Promise<Task> {
    this.requireStage(taskId, "needs-input");
    this.update(taskId, { readinessNote: null });
    await this.check(taskId);
    return this.requireTask(taskId);
  }

  async pull(taskId: string): Promise<void> {
    const task = this.requireStage(taskId, "backlog");
    const gate = dependencyGateOf(task, this.tasks, this.host.dependencyContext());
    if (!gate.ready) return;
    const supervisor = this.host.supervisorAgent();
    if (gate.stack !== task.stack) this.update(taskId, { stack: gate.stack });
    if (task.steps.length > 0 && (task.isChecked || !supervisor)) {
      await this.resumeCurrentStep(taskId);
      return;
    }
    if (task.isChecked || !supervisor) {
      await this.begin(taskId, task.risk ?? DEFAULT_RISK);
      return;
    }
    await this.startReadinessCheck(taskId, supervisor);
  }

  private validateDraft(draft: TaskDraft, taskId: string | null): TaskDraft & { waitForMerge: boolean } {
    const title = draft.title.trim();
    if (!title) throw new TaskError("A task needs a title");
    if (title.length > MAX_TITLE_LENGTH) throw new TaskError(`Task titles are limited to ${MAX_TITLE_LENGTH} characters`);
    if (draft.description.length > MAX_DESCRIPTION_LENGTH) throw new TaskError(`Task descriptions are limited to ${MAX_DESCRIPTION_LENGTH} characters`);
    if (draft.mode.kind === "goal-only" && !draft.goal) throw new TaskError("A goal-only task needs a goal");
    const unprovable = draft.goal ? unprovableEvidenceIn(draft.goal.condition) : [];
    if (unprovable.length > 0) throw new TaskError(`The goal asks for evidence the developer can never produce: ${unprovable.join("; ")}. Rewrite that part of the goal`);
    const acceptance = (draft.acceptance ?? []).map((command) => command.trim()).filter(Boolean);
    if (acceptance.length > MAX_ACCEPTANCE_COMMANDS) throw new TaskError(`A task takes at most ${MAX_ACCEPTANCE_COMMANDS} acceptance commands`);
    if (acceptance.some((command) => command.length > MAX_ACCEPTANCE_COMMAND_LENGTH)) throw new TaskError(`An acceptance command is limited to ${MAX_ACCEPTANCE_COMMAND_LENGTH} characters`);
    if (draft.goal && draft.goal.condition.trim().length > maxGoalLength()) throw new TaskError(`Goals are limited to ${maxGoalLength()} characters, because Claude Code's /goal takes at most ${GOAL_CONDITION_LIMIT} and agent-fleet adds its evidence rules; this one has ${draft.goal.condition.trim().length}`);
    const contradicted = draft.goal ? contradictedCommands(draft.goal.condition, acceptance) : [];
    if (contradicted.length > 0) throw new TaskError(`The goal says not to run ${contradicted.map((command) => `\`${command}\``).join(", ")}, but it is an acceptance command Agent Fleet runs itself. Make the goal and the acceptance commands agree`);
    const unaccepted = draft.goal ? unacceptedScripts(draft.goal.condition, acceptance) : [];
    if (unaccepted.length > 0) {
      throw new TaskError(`The goal measures the result with ${unaccepted.map((script) => `\`${script}\``).join(", ")}, but no acceptance command runs it. Add the command that runs it as an acceptance command, written to exit non-zero when the result misses its threshold and to finish within ${CHECK_TIME_LIMIT}: Agent Fleet runs it itself after the change, where it must pass`);
    }
    const dependsOn = [...new Set(draft.dependsOn)];
    const unknown = dependsOn.filter((dependencyId) => !this.tasks.has(dependencyId));
    if (unknown.length > 0) throw new TaskError(`Unknown tasks in dependsOn: ${unknown.join(", ")}`);
    if (taskId && dependsOn.includes(taskId)) throw new TaskError("A task cannot depend on itself");
    const targetBranch = draft.targetBranch?.trim() || null;
    const parentId = draft.parentId?.trim() || null;
    const integrationBranch = draft.integrationBranch?.trim() || null;
    if (parentId && integrationBranch) throw new TaskError("A task is either a parent with an integration branch or a sub-task, not both");
    if (integrationBranch && (!BRANCH_NAME_PATTERN.test(integrationBranch) || integrationBranch.includes("..") || integrationBranch.endsWith("/") || integrationBranch.endsWith(".lock"))) {
      throw new TaskError(`${integrationBranch} is not a valid branch name`);
    }
    if (integrationBranch && this.listTasks().some((task) => task.id !== taskId && task.integrationBranch === integrationBranch)) {
      throw new TaskError(`Another task already uses the integration branch ${integrationBranch}`);
    }
    return { ...draft, title, description: draft.description.trim(), acceptance, dependsOn, waitForMerge: draft.waitForMerge ?? this.tasks.get(taskId ?? "")?.waitForMerge ?? false, targetBranch, parentId, integrationBranch };
  }

  private async startReadinessCheck(taskId: string, supervisor: AgentProfile): Promise<void> {
    const task = this.requireTask(taskId);
    const home = this.host.requireProject(task.homeProjectId);
    const prompt = [
      `You are the supervisor of agent-fleet task "${task.title}". Do not change anything. The task is never sent back to its author and nobody answers questions while it runs: a planner clarifies it and decides every open point right after you. Your job is only to judge its risk and name its commit.`,
      `Main repository: ${home.name} (you are in a copy of it).`,
      `Task description:\n${task.description || "(empty)"}`,
      task.acceptance.length > 0 ? `Acceptance commands Agent Fleet will run itself after the change: ${task.acceptance.map((command) => `\`${command}\``).join(", ")}` : "",
      describeDecisions(task),
      describeAgent(supervisor, this.host.sharedSkillsOf(home.id)),
      "Judge risk by the change: high for auth, payments, data migrations, contract changes (openapi.yaml, ERD.md), CI or release; medium for ordinary product logic, caching, prompts, config; low for docs, copy, tests or small isolated fixes.",
      "Read the repository's pull-request rules (CI workflows triggered on pull_request, CLAUDE.md, CONTRIBUTING): write the commit and PR title in the format they require, and say whether they require the pull request to link a GitHub issue.",
      "You are also the last check before the task is handed over: after this, nobody can fix the task itself. Read the repository (you are in a copy) and find what would make the task impossible to finish as written.",
      "End your reply with exactly these lines:",
      "Risk: low | medium | high",
      "Commit: <type>(<scope>): <imperative description, lowercase, under 72 characters>",
      "Issue: required | not-required",
      "Reasons: <one line: why this risk>",
      "Uncovered: none | <each thing the request asks for that no line under \"Done when:\" covers, separated by \" ; \">",
      "Spec: none | <each problem with the task itself, written as one question its author can answer, separated by \" ; \">",
      ...(task.criteria.length > 0 ? task.criteria : criteriaOf(task.description)).map((criterion, index) => `Proof ${index + 1}: \`<command>\` | none   (for: ${criterion})`),
      "For Spec, name only these problems: a criterion that cannot be checked (no who, case or expected result, such as 'faster' or 'nicer'); criteria that contradict each other or an acceptance command; something the task assumes that the repository shows is false (a field, screen, endpoint, file or command it names does not exist); work this machine cannot do (a production key or service missing from .env and the workspace context); an open decision that changes what the user gets (a format, an audience, which screen) that neither the task nor a decision above answers. Small choices are not problems: the planner makes them. When in doubt, none.",
      "For each Proof line, give one command, run from the repository root, that checks that criterion and exits non-zero while the feature is missing: an existing test, a test or script the developer will write in the repository (name its file; it may not exist yet), or a short inline `node -e` or `python -c`. When the criterion names its own command after Proof:, give that command unless it cannot check the criterion. It must start and stop any server it needs itself, and use no $(…) and no redirect to a file. Write none when no command can check it (a look, a feeling, a production-only effect).",
      "For Uncovered, read the request (the description above its \"Done when:\" list) and name only a concrete outcome it asks for (a screen, a field, an answer, a case, a number) that no \"Done when:\" line would check. Background, motivation and how to build it are not outcomes. When in doubt, write none: this is the one thing that sends a task back to its author.",
    ].join("\n");
    const run = await this.startRun({
      taskId,
      role: "supervise",
      projectId: home.id,
      agentId: supervisor.id,
      prompt,
      instructions: null,
      goalRounds: null,
      reuseRunId: null,
      extraDirs: [this.taskDirectory(taskId)],
    });
    this.update(taskId, { stage: this.requireTask(taskId).isHeld ? "on-hold" : "checking", checkRunId: run.id });
    await this.host.persist();
  }

  // Intake: the handover gate, the services, the acceptance commands on the target branch. A task
  // that fails one waits here for the person who handed it over.
  private async runIntakeChecks(taskId: string, verdict: ReadinessVerdict | null = null): Promise<void> {
    this.probing.add(taskId);
    try {
      await this.checkReadyForHandover(taskId, verdict);
      if (this.requireTask(taskId).stopKind === null) await this.checkEnvironmentAtIntake(taskId);
      if (this.requireTask(taskId).stopKind === null) await this.probeAcceptance(taskId, verdict?.proofPlan ?? null);
    } finally {
      this.probing.delete(taskId);
    }
  }

  // The task was checked in the chat where it was written: its author and Claude settled the review
  // and the proofs there, so intake only runs Agent Fleet's own checks again, without the supervisor.
  private async finishPreCheckedIntake(taskId: string, checked: NonNullable<Task["preChecked"]>): Promise<void> {
    const verdict: ReadinessVerdict = { needsIssue: this.host.requiresIssue(this.requireTask(taskId).homeProjectId), risk: null, reasons: `Checked with its author when it was written (${checked.checkedAt}).`, commitTitle: checked.commitTitle, uncovered: null, specProblems: [], proofPlan: checked.proofs };
    await this.runIntakeChecks(taskId, verdict);
    if (this.requireTask(taskId).stopKind !== null) {
      await this.host.persist();
      return;
    }
    const task = this.requireTask(taskId);
    this.update(taskId, { stage: task.isHeld ? "on-hold" : "backlog", isChecked: true, checkRunId: null, risk: task.risk ?? DEFAULT_RISK, readinessNote: verdict.reasons, commitTitle: checked.commitTitle, isUnclear: false });
    if (verdict.needsIssue) await this.linkIssue(taskId);
    await this.host.persist();
  }

  private handoverFactsOf(projectId: string, developer: AgentProfile | undefined): HandoverFacts {
    return { landsByPullRequest: this.host.landsByPullRequest(projectId), acceptsLocalLanding: this.host.acceptsLocalLanding(projectId), rescuerActs: this.host.rescuerActsOn(projectId), developerCommands: developer?.commandAllowlist ?? null };
  }

  gapsOfDraft(input: TaskDraft & { homeProjectId: string }, fixesPullRequest: Task["fixesPullRequest"]): HandoverGap[] {
    let draft: TaskDraft;
    try {
      draft = this.validateDraft(input, null);
    } catch (error) {
      if (!(error instanceof TaskError)) throw error;
      return [invalidDraftGapOf(input, error.message)];
    }
    const settings = this.host.antiStuckOf(input.homeProjectId);
    if (!settings.handoverGate || settings.policy !== "enforce") return [];
    return findHandoverGaps(draftAsTask(draft, fixesPullRequest), this.handoverFactsOf(input.homeProjectId, this.host.developerFor(input.homeProjectId)));
  }

  // check_task: the intake a task would get, run on a draft before it exists, so the chat that writes
  // it can fix every gap with its author before handing it over. Nothing is created or saved.
  async checkDraft(input: TaskDraft & { homeProjectId: string }, proofs: readonly (string | null)[]): Promise<TaskCheckResult> {
    this.host.requireProject(input.homeProjectId);
    const draft = this.validateDraft(input, null);
    const settings = this.host.antiStuckOf(input.homeProjectId);
    const criteria = criteriaOf(draft.description);
    const developer = this.host.developerFor(input.homeProjectId);
    const gaps = findHandoverGaps(draftAsTask(draft, null), this.handoverFactsOf(input.homeProjectId, developer)).map((gap) => gap.detail);
    const environment = await this.host.checkEnvironment(input.homeProjectId);
    if (!environment.ok) gaps.push(`${this.host.requireProject(input.homeProjectId).name} is not ready: ${environment.detail}`);
    const allowed = developer?.commandAllowlist ?? [];
    const gateLists = this.gateListsAround(input.homeProjectId);
    const planned = commandsToProbe(criteria, proofs, allowed, gateLists);
    const acceptance = (draft.acceptance ?? []).filter((command) => isCommandAllowed(command, allowed));
    let probed: readonly ProbedCommand[] | null = null;
    let probe: AcceptanceProbe | null = null;
    if (settings.probeAcceptance) {
      probe = await this.host.probeOnTarget(input.homeProjectId, draft.targetBranch, acceptance, planned).catch((error: unknown) => {
        this.host.reportError("check_task could not try the commands on the target branch", error);
        gaps.push(PROBE_FAILED);
        return null;
      });
      probed = probe?.results ?? [];
    }
    if (probe?.cannotRun) gaps.push(probe.cannotRun);
    const { proofPlan, problems } = planProofs(criteria, proofs, probed, allowed, TARGET_BRANCH, gateLists);
    gaps.push(...problems);
    return { ready: gaps.length === 0, gaps, proofPlan, needsIssue: this.host.requiresIssue(input.homeProjectId), checkedAt: this.host.now().toISOString() };
  }

  private async finishReadinessCheck(taskId: string, runId: string): Promise<void> {
    const verdict = readReadinessVerdict(await this.host.finalMessageOf(runId));
    await this.host.removeRunWorktree(runId);
    // The probe runs while the task still counts as being checked, so neither the scheduler nor a
    // Start can take it before the probe has decided.
    await this.runIntakeChecks(taskId, verdict);
    if (this.requireTask(taskId).stopKind !== null) {
      await this.host.persist();
      return;
    }
    const task = this.requireTask(taskId);
    this.update(taskId, {
      stage: task.isHeld ? "on-hold" : "backlog",
      isChecked: true,
      checkRunId: null,
      risk: task.risk ?? verdict?.risk ?? DEFAULT_RISK,
      readinessNote: verdict?.reasons || null,
      commitTitle: verdict?.commitTitle ?? null,
      isUnclear: false,
    });
    if (verdict?.needsIssue) await this.linkIssue(taskId);
    await this.host.persist();
  }

  private async linkIssue(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const hasIssue = task.source !== null || [...`${task.title}\n${task.description}`.matchAll(ISSUE_REFERENCE_PATTERN)].length > 0;
    if (hasIssue) return;
    try {
      const body = `${task.description}\n\n---\nTạo tự động bởi Agent Fleet cho task ${task.id.slice(0, 8)}, vì repository bắt pull request phải liên kết một issue.`;
      const issueNumber = await this.host.createIssue(task.homeProjectId, task.title, body);
      this.update(taskId, { description: `${task.description}\n\nRefs #${issueNumber}`, readinessNote: `${task.readinessNote ? `${task.readinessNote} ` : ""}Agent Fleet đã tạo issue #${issueNumber} vì repository bắt pull request phải liên kết một issue.` });
    } catch (error) {
      this.host.reportError(`Could not create an issue for task ${taskId}`, error);
      const message = error instanceof Error ? error.message : String(error);
      this.update(taskId, { personTodos: mergePersonTodos(task.personTodos, [`[before-merge] Tạo một issue GitHub cho task này và thêm \`Refs #<số issue>\` vào pull request; Agent Fleet không tạo được (${message.slice(0, 200)}).`]) });
    }
  }

  private async begin(taskId: string, risk: TaskRisk): Promise<void> {
    const task = this.requireTask(taskId);
    const isSubTask = task.parentId !== null && task.mode.kind === "auto";
    const workflow = this.host.workflowFor(task, isSubTask ? SUB_TASK_WORKFLOW_RISK : risk);
    const isFeatureBranchRun = task.integrationBranch !== null;
    const baseSteps = isFeatureBranchRun ? workflow.steps.filter((step) => step.role !== "plan") : workflow.steps;
    const plannerAgent = this.host.plannerAgent();
    const planner = this.host.workflowFor(task, SUB_TASK_WORKFLOW_RISK).steps.find((step) => step.role === "plan") ?? (plannerAgent ? { role: "plan" as const, agentId: plannerAgent.id, waitForApproval: false } : undefined);
    const needsPlanning = !isFeatureBranchRun && !baseSteps.some((step) => step.role === "plan") && planner !== undefined;
    const steps = needsPlanning && planner ? [planner, ...baseSteps] : baseSteps;
    const workflowName = isSubTask ? `${workflow.name} (feature part)` : workflow.name;
    this.update(taskId, { risk, workflowName, steps: steps.map((step) => ({ ...step })), stepIndex: 0 });
    await this.startStep(taskId);
  }

  async approve(taskId: string): Promise<Task> {
    this.requireStage(taskId, "awaiting-approval");
    await this.advance(taskId);
    return this.requireTask(taskId);
  }

  async reject(taskId: string): Promise<Task> {
    this.requireStage(taskId, "awaiting-approval");
    this.update(taskId, { stage: "rejected" });
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
    return this.requireTask(taskId);
  }

  async requestChanges(taskId: string, note: string): Promise<Task> {
    const task = this.requireStage(taskId, "awaiting-approval");
    if (task.steps[task.stepIndex]?.role !== "plan") throw new TaskError("Changes can only be requested on a plan; approve or reject the review instead");
    if (!note.trim()) throw new TaskError("Say what should change in the plan");
    this.update(taskId, { stage: "planning", revisionNote: note.trim() });
    await this.startPlanning(taskId);
    return this.requireTask(taskId);
  }

  async getDocuments(taskId: string): Promise<TaskDocuments> {
    const task = this.requireTask(taskId);
    const directory = this.taskDirectory(taskId);
    const summaryPath = join(directory, SUMMARY_FILE);
    const summary = this.summaryOf(task);
    await writeFile(summaryPath, this.host.maskSecrets(summary), "utf8").catch(() => undefined);
    return {
      summary: { path: summaryPath, content: this.host.maskSecrets(summary) },
      plan: await this.readDocument(task.planPath),
      review: await this.readDocument(task.reviewPath),
      diagnosis: await this.readDocument(join(directory, DIAGNOSIS_FILE)),
      checks: await this.readDocument(join(directory, CHECK_EVIDENCE_FILE)),
      pullRequest: await this.readDocument(join(directory, PR_BODY_FILE)),
      proof: await this.readDocument(join(directory, PROOF_FILE)),
      verification: await this.readDocument(task.verification?.path ?? join(directory, VERIFICATION_FILE)),
      images: await this.imagesOf(directory, task.reviewPath),
    };
  }

  private async imagesOf(directory: string, reviewPath: string | null): Promise<Record<string, string>> {
    const review = reviewPath ? await readOptional(reviewPath) : null;
    const images: Record<string, string> = {};
    for (const path of localImagesOf(review ?? "").slice(0, MAX_IMAGES)) {
      const type = IMAGE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];
      const content = type ? await readFile(join(directory, path)).catch(() => null) : null;
      if (type && content && content.length <= MAX_IMAGE_BYTES) images[path] = `data:${type};base64,${content.toString("base64")}`;
    }
    return images;
  }

  async onRunFinished(run: Run): Promise<void> {
    if (!run.taskId) return;
    const task = this.tasks.get(run.taskId);
    if (!task) return;
    this.addSpending(task.id, run);
    if (task.stage === "failed" && (task.stopKind !== null || task.stack?.closedAt)) {
      await this.host.persist();
      return;
    }
    if (run.role === "supervise" && task.checkRunId !== run.id) {
      await this.host.removeRunWorktree(run.id);
      return;
    }
    if (task.stage === "not-needed") {
      await this.host.persist();
      return;
    }
    if (run.usageLimitResetAt) {
      this.waitForUsageLimit(task.id, run);
      await this.host.persist();
      return;
    }
    if (run.role === "diagnose") {
      await this.finishDiagnosis(task.id, run);
      await this.host.persist();
      return;
    }
    const wasStoppedByPerson = run.status === "stopped";
    if (run.role === "supervise" && run.status !== "succeeded") {
      const reason = `The readiness check ended as ${run.status}${run.failureReason ? `: ${run.failureReason}` : ""}`;
      if (wasStoppedByPerson) this.park(task.id, reason);
      else this.failRetryably(task.id, reason);
      await this.host.persist();
      return;
    }
    if (run.status !== "succeeded") {
      const reason = `The ${run.role} run ${run.id.slice(0, 8)} ended as ${run.status}${run.failureReason ? `: ${run.failureReason}` : ""}`;
      if (wasStoppedByPerson) this.stopByPerson(task.id, reason);
      else this.failRetryably(task.id, reason);
      await this.host.persist();
      return;
    }
    if (run.role === "supervise") await this.finishReadinessCheck(task.id, run.id);
    if (run.role === "plan") await this.finishPlanning(task.id);
    const exit = run.role === "dev" ? await this.readDeveloperExit(task.id, run) : "none";
    if (exit === "stopped") {
      await this.host.persist();
      return;
    }
    if (run.role === "dev" && run.goalOutcome === "not-met" && exit !== "refused-gate") {
      const project = this.host.requireProject(run.projectId);
      await this.recoverOrPark(task.id, "goal", `The goal was not met in ${project.name} after ${run.goalFeedbackCount} check round(s). Last check: ${run.goalFeedback ?? "no feedback"}`);
      await this.host.persist();
      return;
    }
    if (run.role === "dev" && task.recovery?.kind === "landing") {
      this.update(task.id, { recovery: null });
      await this.complete(task.id);
      return;
    }
    if (run.role === "dev" && task.recovery) this.update(task.id, { recovery: null });
    if (run.role === "dev" && task.fixRunIds.includes(run.id)) {
      await this.continueFixRound(task.id);
      return;
    }
    if (run.role === "dev") await this.continueDevelopment(task.id);
    if (run.role === "review" && run.id === task.codeReviewRunId) {
      await this.finishCodeReview(task.id);
      await this.host.persist();
      return;
    }
    if (run.role === "review") await this.finishReview(task.id);
  }

  // Checked once, before any developer run: a task must say how its completion is shown. Without
  // completion criteria, a goal or a command for the verifier, nothing can show it is done.
  private proofProblems(task: Task): string[] {
    const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
    return criteria.length === 0 && task.acceptance.length === 0 && !task.goal ? ["the task has no completion criteria, goal or acceptance command, so nothing can show it is done"] : [];
  }

  private currentStep(taskId: string): WorkflowStep {
    const task = this.requireTask(taskId);
    const step = task.steps[task.stepIndex];
    if (!step) throw new TaskError(`Task ${taskId} has no step ${task.stepIndex + 1}`);
    return step;
  }

  private async startStep(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const step = task.steps[task.stepIndex];
    if (!step) {
      await this.complete(taskId);
      return;
    }
    if (step.role === "plan") await this.startPlanning(taskId);
    if (step.role === "dev") {
      if (task.devRunIds.length === 0) {
        const problems = this.proofProblems(task);
        if (problems.length > 0) {
          this.park(taskId, `Chưa giao cho developer vì thước đo hoàn thành chưa dùng được: ${problems.join("; ")}. Sửa task rồi kéo lại vào Queued.`);
          await this.host.persist();
          return;
        }
      }
      const repoOrder = task.repoOrder.length > 0 ? task.repoOrder : [[task.homeProjectId]];
      if (!(await this.beginRound(taskId, repoOrder.flat(), []))) {
        await this.host.persist();
        return;
      }
      this.update(taskId, { stage: "developing", devStepIndex: 0, repoOrder });
      await this.startDevStep(taskId);
    }
    if (step.role === "review") await this.startReview(taskId);
  }

  private async finishStep(taskId: string): Promise<void> {
    if (this.currentStep(taskId).waitForApproval) {
      this.update(taskId, { stage: "awaiting-approval" });
      await this.host.persist();
      return;
    }
    await this.advance(taskId);
  }

  private async advance(taskId: string): Promise<void> {
    this.update(taskId, { stepIndex: this.requireTask(taskId).stepIndex + 1 });
    await this.startStep(taskId);
  }

  private async startPlanning(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const agent = this.host.requireAgent(this.currentStep(taskId).agentId);
    const home = this.host.requireProject(task.homeProjectId);
    const repositories = this.host.workspaceProjectsOf(home.id);
    const others = repositories.filter((project) => project.id !== home.id);
    const homeGates = hasReviewStep(task) ? this.host.gatesOf(home.id) : [];
    const directory = this.taskDirectory(taskId);
    const previousPlan = task.planPath ? `\nRevise the existing plan at ${task.planPath}; the user asked for these changes:\n${task.revisionNote ?? ""}\n` : "";

    const prompt = [
      `You are the planner for agent-fleet task "${task.title}". You clarify the task, decide everything still open, and plan it. The task is never sent back to a person and nobody answers questions while it runs, so never ask and never stop: when something is unclear, read the code and the repositories, pick what fits the task and the existing design best, and record it under ## Decisions.`,
      task.description ? `\nTask description:\n${task.description}\n` : "",
      previousPlan,
      describeEarlierWork(task, this.tasks.get(task.stack?.taskId ?? "")?.title),
      task.goal ? `The task author's idea of how to prove it, as a hint for the criteria (not a script to keep): ${task.goal.condition}` : "",
      task.acceptance.length > 0 ? `Commands the task author gave, which an independent verifier runs itself before the work may land: ${task.acceptance.map((command) => `\`${command}\``).join(", ")}.` : "",
      describeAgent(agent, this.host.sharedSkillsOf(home.id)),
      task.fixesPullRequest?.mergeBase ? `This task resolves the conflicts of merging origin/${task.fixesPullRequest.mergeBase} into a pull request. Agent Fleet stages the conflicted files and commits the merge itself, and agents cannot run git, so no criterion may depend on git's view of the merge (staged, resolved, the index, a commit): prove it by no conflict marker left and the repository's checks passing.` : "",
      ...[home, ...others].map((project) => describeTestAccounts(project.name, this.host.testAccountsOf(project.id))),
      "Before the task breakdown, write a `## Real path` section: for each acceptance criterion, follow what the user does (the question asked, the button tapped) through the code the product really runs, from the entry point through routing and the agent or function that answers to the tools, prompts and data it reads, with file and line, for the exact case the criterion describes (for example a guest who is not signed in). Say where this task's change enters that path. If the change never reaches it, for example data the answering agent never reads or a step that stops the user before it, widen the plan to the real path and record that under ## Decisions.",
      "A repository rule you rely on must be quoted with its file and line; a rule you cannot quote does not exist, so never cite one from memory or from an earlier task. Whether the developer's test files stay in the repository is decided only by the task or such a quoted rule; when neither says, a test file being there or not is never a finding, never out of scope and never a reason to block.",
      "End the plan with these three sections:",
      "- `## Tiêu chí`: the acceptance criteria, in plain Vietnamese for the task's owner, one `- ` line each: what a user or caller sees or gets, for the exact case (who, signed in or not, which screen, which request). Cover every 'Done when' line of the task and at least one 'must not break' line, and keep every number the task gives. Never make a criterion or its proof stricter than the task: for 'no export named add', the proof lists the exports; it is never a text search of the whole repository. Everything is shown in the developer's worktree, before anything lands. The proof of one criterion is the smallest real check of its own case: only the questions or requests that case is about (three to five), run once. A whole eval suite, or any command that takes more than about 3 minutes, never proves a single criterion; it proves the 'must not break' line, run once at the end. Never write a command, a test name, a hash or a count as a criterion. End each line with ` — Bằng chứng: ` and how it will be shown: `Ảnh chụp` of the screen in that state for anything a user sees (name the page and the state); `curl` with the request and the response for an API (name the method, the path and the case); `Script` with its output for behaviour with no screen or API, such as a job, a prompt or a model's answer (say what the script runs and what its output must show).",
      homeGates.length > 0 ? `Agent Fleet runs the repository's gates itself after the developer: ${homeGates.map((command) => `\`${command}\``).join(", ")}. By that run alone it judges only a criterion that promises nothing but that everything else still works or that the gates still pass. Such a line says only that ("Không có gì khác bị hỏng", "Toàn bộ bộ test vẫn pass"), and its proof names, in backticks, every gate that runs a check the line names (a line about lint, typecheck and tests names all three gates, a line about every check names every gate, a line that names no check names at least the gate that runs the tests), and no other command. A criterion that promises behaviour needs a proof of its own that shows that behaviour, never just a gate: a gate already passes before the change.` : "",
      "- `## Decisions`: every choice that changes what gets built or how it is proven, such as a change that never reaches the real path or criteria that contradict each other. Pick the option that keeps every acceptance criterion and number. One `- ` line each: the decision, then ` — ` and the reason. Write `- None` when there is none. Agent Fleet records them on the task and in the pull request for the owner to check.",
      "- `## Cần người làm`: only what no agent can do on this machine: a key or credential that is not in the repository's .env, a server or production change, a change under deploy/ or .github/. One `- ` line each saying exactly what the person must do, or `- None`. It never stops the task: the agents do everything else, and the pull request lists these for the person merging.",
      PERSON_TODO_LABELS_INSTRUCTION,
      `Write the plan to exactly ${join(directory, PLAN_FILE)} (this replaces any default location a skill uses).`,
      `Then write ${join(directory, ORDER_FILE)} as JSON {"order": [["repo-name", ...], ...]}: the repositories that need changes, in the order they must change; repositories in the same inner list can change at the same time.`,
      `Use only these repository names (the first is the current directory):\n${describeRepositories([home, ...others])}`,
      "Do not change any code.",
    ].join("\n");

    const run = await this.startRun({
      taskId,
      role: "plan",
      projectId: home.id,
      agentId: agent.id,
      prompt,
      instructions: null,
      goalRounds: null,
      reuseRunId: null,
      extraDirs: [directory, ...others.map((project) => project.repoPath)],
    });
    this.update(taskId, { stage: "planning", planRunIds: [...task.planRunIds, run.id], planPath: null, repoOrder: [] });
    await this.host.persist();
  }

  private async finishPlanning(taskId: string): Promise<void> {
    const directory = this.taskDirectory(taskId);
    const planPath = join(directory, PLAN_FILE);
    const plan = await readOptional(planPath);
    if (!plan?.trim()) {
      this.failRetryably(taskId, `The planner did not write ${planPath}`);
      await this.host.persist();
      return;
    }
    const order = this.parseOrder(taskId, await readOptional(join(directory, ORDER_FILE)));
    if (!order) {
      await this.host.persist();
      return;
    }
    const planned = planCriteriaOf(plan);
    const criteria = planned.length > 0 ? planned : criteriaOf(this.requireTask(taskId).description);
    this.update(taskId, { planPath, repoOrder: order, criteria, personTodos: mergePersonTodos(this.requireTask(taskId).personTodos, personTodosOf(plan)) });
    this.recordPlannerDecisions(taskId, planDecisionsOf(plan));
    await this.finishStep(taskId);
  }

  private recordPlannerDecisions(taskId: string, notes: readonly string[]): void {
    const task = this.requireTask(taskId);
    const known = new Set(task.decisions.map((decision) => decision.note));
    let decisions = task.decisions;
    for (const note of notes) {
      const trimmed = note.length <= MAX_DECISION_LENGTH ? note : `${note.slice(0, MAX_DECISION_LENGTH - 1)}…`;
      if (known.has(trimmed)) continue;
      const next = [...decisions, { by: "planner" as const, note: trimmed, reason: null, at: this.host.now().toISOString() }];
      if (task.goal && fullGoal(task.goal.condition, next).length > GOAL_CONDITION_LIMIT) break;
      decisions = next;
    }
    if (decisions !== task.decisions) this.update(taskId, { decisions });
  }

  private parseOrder(taskId: string, text: string | null): string[][] | null {
    const task = this.requireTask(taskId);
    const allowed = new Map(this.host.workspaceProjectsOf(task.homeProjectId).map((project) => [project.name.toLowerCase(), project.id]));
    if (!text) {
      this.failRetryably(taskId, "The planner did not write the repository order");
      return null;
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      this.failRetryably(taskId, "The repository order is not valid JSON");
      return null;
    }
    const parsed = orderSchema.safeParse(json);
    if (!parsed.success) {
      this.failRetryably(taskId, `The repository order has the wrong shape: ${parsed.error.message}`);
      return null;
    }
    const unknownNames = parsed.data.order.flat().filter((name) => !allowed.has(name.toLowerCase()));
    if (unknownNames.length > 0) {
      this.stopForAutomaticFix(taskId, `The repository order names repositories outside the workspace: ${unknownNames.join(", ")}`);
      return null;
    }
    const seen = new Set<string>();
    return parsed.data.order
      .map((step) => step.map((name) => allowed.get(name.toLowerCase()) ?? "").filter((id) => !seen.has(id) && seen.add(id)))
      .filter((step) => step.length > 0);
  }

  private async startDevStep(taskId: string): Promise<void> {
    const step = this.requireTask(taskId).repoOrder[this.requireTask(taskId).devStepIndex];
    if (!step) {
      await this.finishStep(taskId);
      return;
    }
    if (this.stopIfGoalTooLong(taskId)) {
      await this.host.persist();
      return;
    }
    await this.dropSupersededDevRuns(taskId, step);
    const task = this.requireTask(taskId);
    const stepAgent = this.host.requireAgent(this.currentStep(taskId).agentId);
    const earlierWorktrees = task.devRunIds
      .map((runId) => this.host.requireRun(runId).worktreePath)
      .filter((path): path is string => path !== null);
    const directory = this.taskDirectory(taskId);
    await mkdir(join(directory, PROOF_DIRECTORY), { recursive: true });
    const startedIds: string[] = [];
    for (const projectId of step) {
      const project = this.host.requireProject(projectId);
      const agent = this.host.devAgentFor(projectId) ?? stepAgent;
      const instructions = [
        `You are the developer for agent-fleet task "${task.title}" in repository ${project.name}.`,
        task.planPath
          ? `The plan is ${task.planPath} (pass it as plan_path to skills that take one). Treat it as approved for development even though its status line may say otherwise. Implement only the parts that belong to ${project.name}; other repositories are handled by other agents.`
          : `There is no written plan. The task is:\n${task.description || task.title}`,
        describeAgent(agent, this.host.sharedSkillsOf(projectId)),
        earlierWorktrees.length > 0 ? `Repositories already changed for this task (read them for contracts you depend on):\n${earlierWorktrees.join("\n")}` : "",
        describeFeatureWorktree(task),
        describeEarlierWork(task, this.tasks.get(task.stack?.taskId ?? "")?.title),
        describeConflictMerge(task),
        describeReopen(task),
        describeDecisions(task),
        this.describeChecks(task, projectId),
        describeTestAccounts(project.name, this.host.testAccountsOf(projectId)),
        "You run unattended: never ask questions and never wait for a person. Decide what is unclear yourself, in the way that fits the task and the code best, and say what you decided in proof.md.",
        BLOCKED_AND_QUESTIONS_INSTRUCTION,
        this.describeRounds(task),
        handoffInstruction(join(directory, HANDOFF_FILE), Math.max(1, task.spent.rounds)),
        this.describeProof(task),
        `Tests: if ${TASK_GUIDE_NAMES} exists in your working directory, read it first and follow its rules for tests and proof. Tests you write drive the real code path; when one fails, fix the code, not the test. Whether a test stays in the repository afterwards is up to the task or a repository rule you can quote; when neither says, delete the tests you wrote only to check your work once they pass. ${this.describeSuiteRule(task, "Do not run the repository's whole suites; Agent Fleet runs its gates itself.")} git is not available to you, so never claim anything that needs it, such as a diff or a branch name.`,
        "Do not build fake services or simulated environments to make a check look passed. The repository's .env holds real keys, so a service those keys reach (a model, an embedding API, a database URL in it) is reachable: run the real thing before you say a service is unreachable, and quote its exact error if it fails. Only a service with no key or address in .env counts as unreachable.",
        "The repository's .env is in place for the code to load; never read, print or copy it.",
        "Do not try to run git; agent-fleet commits and gathers your work.",
      ].join("\n");
      const goal = this.goalFor(task, project);
      const run = await this.startRun({
        taskId,
        role: "dev",
        projectId,
        agentId: agent.id,
        prompt: goal ? `/goal ${goal}` : instructions,
        instructions: goal ? `${instructions}\n${GOAL_VERDICT_INSTRUCTION}` : null,
        goalRounds: goal ? (task.goal?.rounds ?? DEFAULT_GOAL_ROUNDS) : null,
        reuseRunId: null,
        extraDirs: [directory, ...earlierWorktrees],
      });
      startedIds.push(run.id);
    }
    this.update(taskId, { devRunIds: [...this.requireTask(taskId).devRunIds, ...startedIds] });
    await this.host.persist();
  }

  private async dropSupersededDevRuns(taskId: string, projectIds: readonly string[]): Promise<void> {
    const devRunIds = this.requireTask(taskId).devRunIds;
    const superseded = devRunIds.filter((runId) => projectIds.includes(this.host.requireRun(runId).projectId));
    if (superseded.length === 0) return;
    this.update(taskId, { devRunIds: devRunIds.filter((runId) => !superseded.includes(runId)) });
    for (const runId of superseded) await this.host.removeRunWorktree(runId);
  }

  private criteriaFor(task: Task): string[] {
    return task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  }

  private repositoriesOf(task: Task): string[] {
    return task.repoOrder.length > 0 ? [...new Set(task.repoOrder.flat())] : [task.homeProjectId];
  }

  // The gates of every repository a task may change; at intake the plan has not picked them yet.
  private gateListsAround(homeProjectId: string): string[][] {
    return [...new Set([homeProjectId, ...this.host.workspaceProjectsOf(homeProjectId).map(({ id }) => id)])].map((projectId) => this.host.gatesOf(projectId));
  }

  private criteriaWithGates(task: Task, gatesFor: (criterion: string, gates: readonly string[]) => string[]): FleetRunCriterion[] {
    return this.criteriaFor(task).map((criterion, index) => ({
      number: index + 1,
      criterion,
      checks: this.repositoriesOf(task).flatMap((projectId) => gatesFor(criterion, this.host.gatesOf(projectId)).map((command) => ({ projectId, command }))),
    }));
  }

  // The one place that decides which criteria Agent Fleet judges by its own run of the gates. A
  // criterion that reads the same as one somebody else proves stays with them, and so does one that
  // names a check of any repository of the task that its proof does not run.
  private fleetRunCriteriaOf(task: Task): FleetRunCriterion[] {
    if (!hasReviewStep(task)) return [];
    const gateLists = this.repositoriesOf(task).map((projectId) => this.host.gatesOf(projectId));
    const graded = this.criteriaWithGates(task, gateCommandsProving).map((entry) => (gateLists.some((gates) => leavesNamedCheckUncovered(entry.criterion, gates)) ? { ...entry, checks: [] } : entry));
    const othersKeys = new Set([...manualCriteriaOf(task), ...graded.filter(({ checks }) => checks.length === 0).map(({ criterion }) => criterion)].map(criterionKey));
    return graded.filter(({ criterion, checks }) => checks.length > 0 && !othersKeys.has(criterionKey(criterion)));
  }

  // Criteria left to the developer that ask for a gate too, next to other evidence for example; with
  // a repository, only its gates.
  private ownCriteriaWithGates(task: Task, projectId?: string): FleetRunCriterion[] {
    const fleetRun = new Set(this.fleetRunCriteriaOf(task).map(({ number }) => number));
    return this.criteriaWithGates(task, (criterion, gates) => [...gateCommandsProving(criterion, gates), ...gatesAskedAlongside(criterion, gates)])
      .map((entry) => ({ ...entry, checks: entry.checks.filter((check) => projectId === undefined || check.projectId === projectId) }))
      .filter(({ number, checks }) => checks.length > 0 && !fleetRun.has(number));
  }

  private isFleetRun(task: Task, criterion: string): boolean {
    return this.fleetRunCriteriaOf(task).some((entry) => criterionKey(entry.criterion) === criterionKey(criterion));
  }

  private requiredGatesOf(task: Task): GateCheck[] {
    return [...this.fleetRunCriteriaOf(task), ...this.ownCriteriaWithGates(task)].flatMap(({ checks }) => checks);
  }

  private gradeFleetRunCriteria(task: Task): (FleetRunCriterion & { isMet: boolean })[] {
    const passing = new Set(task.verification?.passing ?? []);
    return this.fleetRunCriteriaOf(task).map((entry) => ({ ...entry, isMet: entry.checks.every(({ projectId, command }) => passing.has(checkName(this.host.requireProject(projectId).name, command))) }));
  }

  private failedFleetRunCriteria(task: Task): FleetRunCriterion[] {
    return task.verification ? this.gradeFleetRunCriteria(task).filter(({ isMet }) => !isMet) : [];
  }

  private describeFailedFleetRun(task: Task): string {
    const failed = this.failedFleetRunCriteria(task);
    if (failed.length === 0) return "";
    return `Agent Fleet ran the check of these criteria itself and it failed, so they are not met yet:\n${failed.map(describeFleetRunCriterion).join("\n")}\nThe commands' real output is in ${task.verification?.path ?? ""}: read it and fix what makes them fail.`;
  }

  // The rule against running whole suites gives way when a criterion left to the developer asks for one.
  private describeSuiteRule(task: Task, rule: string): string {
    const hasReview = hasReviewStep(task);
    const isSuiteRunByFleet = hasReview && this.repositoriesOf(task).some((projectId) => hasTestGate(this.host.gatesOf(projectId)));
    const fleetRun = new Set(this.fleetRunCriteriaOf(task).map(({ number }) => number));
    const withGates = new Set(this.ownCriteriaWithGates(task).map(({ number }) => number));
    const isLeftToDeveloper = (criterion: string, number: number) => (asksForWholeSuite(criterion) && !fleetRun.has(number) && !(isSuiteRunByFleet && withGates.has(number))) || (!hasReview && withGates.has(number));
    const numbers = this.criteriaFor(task).flatMap((criterion, index) => (isLeftToDeveloper(criterion, index + 1) ? [index + 1] : []));
    return numbers.length === 0 ? rule : `${rule} The exception is criterion ${numbers.join(", ")}, which asks for the whole suite or a gate that Agent Fleet does not run for this task: run that one yourself, once, at the end.`;
  }

  private goalFor(task: Task, project: Project): string | null {
    if (task.criteria.length > 0) {
      const proofPath = join(this.taskDirectory(task.id), PROOF_DIRECTORY, "proof.md");
      const source = task.planPath ?? "the task";
      const fleetRun = this.fleetRunCriteriaOf(task);
      const commands = commandsOf(fleetRun);
      if (fleetRun.length === task.criteria.length) {
        return fullGoal(`The work ${source} asks for in ${project.name} is done and really works on the code path the product uses, and ${proofPath} says what was tried and what it showed. The acceptance criteria themselves are not part of this goal: Agent Fleet runs ${commands} itself after this session and judges them. Work only a person can do is listed under Cần người làm there instead.`, task.decisions);
      }
      const except = fleetRun.length > 0 ? ` (except criterion ${fleetRun.map(({ number }) => number).join(", ")}, counted from the top of the list: Agent Fleet runs ${commands} itself after this session and judges it, so it is not part of this goal)` : "";
      const ownGates = hasReviewStep(task) ? [] : this.ownCriteriaWithGates(task, project.id);
      const own = ownGates.length > 0 ? ` No review follows this session, so ${commandsOf(ownGates)} is yours to run for criterion ${ownGates.map(({ number }) => number).join(", ")}, and its output in this session decides that part, whatever the rules below say about gates; the behaviour a criterion promises must be shown too.` : "";
      const sharedGates = hasReviewStep(task) ? this.ownCriteriaWithGates(task, project.id) : [];
      const shared = sharedGates.length > 0 ? ` Criterion ${sharedGates.map(({ number }) => number).join(", ")} also names ${commandsOf(sharedGates)} as evidence: this session is not allowed to run that, Agent Fleet runs it afterwards and judges it, so its missing output never makes this goal not met; only the rest of what the criterion promises must be shown here.` : "";
      return fullGoal(`Every acceptance criterion in ${source} that belongs to ${project.name}${except} really works on the code path the product uses, and ${proofPath} shows each one with the evidence the criterion names, made in this session in this worktree (never the main checkout): a screenshot you opened and checked, a curl request with its response, or a script with its output. Work only a person can do is listed under Cần người làm there instead.${own}${shared}`, task.decisions);
    }
    return task.goal && project.id === task.homeProjectId ? fullGoal(task.goal.condition, task.decisions) : null;
  }

  private describeProof(task: Task): string {
    const criteria = this.criteriaFor(task);
    if (criteria.length === 0) return "";
    const proofDirectory = join(this.taskDirectory(task.id), PROOF_DIRECTORY);
    const fleetRun = new Set(this.fleetRunCriteriaOf(task).map(({ number }) => number));
    const own = criteria.map((criterion, index) => `${index + 1}. ${criterion}`).filter((_line, index) => !fleetRun.has(index + 1));
    if (own.length === 0) {
      return [
        `Agent Fleet judges every acceptance criterion of this task itself, so none is yours to prove. Do the work the task asks for, see it work on the code path the product uses, and write ${join(proofDirectory, "proof.md")}: in plain Vietnamese, what you tried and what it showed. Stop every server you started before you finish.`,
        "What only a person can do (a key that is not in .env, a change under deploy/ or .github/, a production server) never stops you: do everything else, and list it under `## Cần người làm` in proof.md with exactly what the person must do.",
        PERSON_TODO_LABELS_INSTRUCTION,
      ].join("\n");
    }
    return [
      `The acceptance criteria${fleetRun.size > 0 ? " you must prove" : ""}:\n${own.join("\n")}`,
      `Work until every criterion really works on the code path the product uses. While you work, run only the quick check of the criterion you are changing: its own cases, one run. Run a whole eval suite, or any command that takes more than about 3 minutes, at most once, at the end; an independent verifier runs the acceptance commands itself afterwards, so never repeat a slow command in a loop. A model's answers vary from run to run: a difference within the spread an eval itself reports across runs (for example 'chênh 1' with --runs 3), or of one case in a suite of dozens, is noise, not a regression; do not chase it. Then prove each criterion with real evidence saved in ${proofDirectory}, the way the criterion says:`,
      `- Ảnh chụp (anything a user sees): start the app yourself in the background on a free port, open the page in the exact state the criterion describes, and save a screenshot \`<n>-<short-name>.png\`. Use the repository's own Playwright when it has one (for example \`pnpm exec playwright screenshot --full-page <url> <file>\`, or a short Playwright script for clicking, typing or signing in); otherwise Edge headless: \`"${EDGE_PATH}" --headless=new --screenshot=<file> --window-size=1280,900 <url>\`. Open the image with Read and check it really shows the criterion before you count it.`,
      "- curl (an API): call the running server with curl and save the exact command, the request body and the full response (status line and body) in `<n>-<short-name>.txt`.",
      "- Script (behaviour with no screen or API): run a script that drives the real code path and prints the input it used and the output it got; save the command and its output in `<n>-<short-name>.txt`.",
      `Then write ${join(proofDirectory, "proof.md")}: for each criterion, its number and text, one plain Vietnamese sentence on what you tried, and the files that show it. Keep scripts you write only for proof in ${proofDirectory}, or delete them before you finish, so they are not committed. Stop every server you started before you finish.`,
      "A criterion only a person can finish (a key that is not in .env, a change under deploy/ or .github/, a production server) never stops you: do everything else, and list it under `## Cần người làm` in proof.md with exactly what the person must do.",
      PERSON_TODO_LABELS_INSTRUCTION,
    ].join("\n");
  }

  private async continueDevelopment(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const stepSize = task.repoOrder[task.devStepIndex]?.length ?? 0;
    const currentStepRuns = task.devRunIds.slice(-stepSize).map((runId) => this.host.requireRun(runId));
    if (!currentStepRuns.every((run) => run.status === "succeeded")) return;
    this.update(taskId, { devStepIndex: task.devStepIndex + 1 });
    await this.startDevStep(taskId);
  }

  private describeChecks(task: Task, projectId: string): string {
    const gates = this.host.gatesOf(projectId);
    const acceptance = projectId === task.homeProjectId ? task.acceptance : [];
    const lines: string[] = [];
    const hasReview = hasReviewStep(task);
    const ownCommands = hasReview ? acceptance.filter((command) => !isGateCommand(command, gates)) : acceptance;
    const runOnce = ownCommands.length === 0 ? "Agent Fleet runs these as gates too, so do not run them yourself." : `Run ${ownCommands.length === acceptance.length ? "them" : ownCommands.map((command) => `\`${command}\``).join(", ")} yourself once, at the end, not after every change; each must finish within ${CHECK_TIME_LIMIT}.`;
    if (acceptance.length > 0) {
      lines.push(`When you finish, a verifier that knows nothing of your run reproduces every criterion and runs the task's acceptance commands itself in this worktree, with the repository's real .env, and the work comes back to you if any fails, whatever you report: ${acceptance.map((command) => `\`${command}\``).join(", ")}. ${runOnce}`);
    }
    const withGates = this.ownCriteriaWithGates(task);
    const ownGates = hasReview ? [] : this.ownCriteriaWithGates(task, projectId);
    if (ownGates.length > 0) lines.push(`This workflow has no review step, so Agent Fleet does not run the repository's gates and nobody else proves these criteria:\n${ownGates.map(describeFleetRunCriterion).join("\n")}\nRun ${commandsOf(ownGates)} yourself, once, at the end, and fix what makes it fail. A passing gate does not show new behaviour: when a criterion promises some, show that it works too.`);
    else if (gates.length > 0) lines.push(`Agent Fleet also runs the repository's gates itself: ${gates.map((command) => `\`${command}\``).join(", ")}. Do not run them yourself and do not report on them: they are not part of your goal.`);
    const fleetRun = this.fleetRunCriteriaOf(task);
    if (fleetRun.length > 0) {
      lines.push(`Agent Fleet runs and judges these acceptance criteria itself, after you finish:\n${fleetRun.map(describeFleetRunCriterion).join("\n")}\nThey are not part of your goal: do not run their commands, do not prove them, and never report the work as blocked because of them. When one fails, the work comes back to you with the command's output to fix.`);
    }
    if (hasReview && withGates.length > 0) {
      lines.push(`These criteria are yours, and also ask for a gate. Agent Fleet runs that gate itself after you finish, so do not run it and never report the work as blocked because of it. A passing gate does not show new behaviour, so show that what each criterion promises really works, and prove everything else they ask for:\n${withGates.map(describeFleetRunCriterion).join("\n")}`);
    }
    if (lines.length > 0) lines.push("A command that takes longer than a foreground command may run in the background: wait for it to finish, then continue. Agent Fleet waits up to 60 minutes for a background command or a scheduled wake-up before it treats the run as stuck.");
    return lines.join("\n");
  }

  private async writeVerification(taskId: string, outcome: VerificationOutcome): Promise<string | null> {
    if (!outcome.ran) return null;
    const path = join(this.taskDirectory(taskId), VERIFICATION_FILE);
    await writeFile(path, `# Checks Agent Fleet ran itself\n\n${this.host.maskSecrets(outcome.report)}\n`, "utf8");
    return path;
  }

  private async verify(taskId: string): Promise<boolean> {
    const outcome = await this.host.verify(taskId, this.requiredGatesOf(this.requireTask(taskId)));
    const path = await this.writeVerification(taskId, outcome);
    if (!path) {
      this.update(taskId, { verification: null });
      return true;
    }
    const previous = this.requireTask(taskId).verification;
    const sameAs = (earlier: string[] | undefined, now: string[] | undefined) => (earlier ?? []).join("\n") === (now ?? []).join("\n");
    const isSameFailure = !outcome.passed && previous !== null && !previous.passed && (outcome.fingerprints ? sameAs(previous.fingerprints, outcome.fingerprints) : sameAs(previous.failures, outcome.failures));
    const repeats = isSameFailure ? previous.repeats + 1 : 0;
    this.update(taskId, { verification: { passed: outcome.passed, path, at: this.host.now().toISOString(), failures: outcome.failures, repeats, fingerprints: outcome.fingerprints ?? [], passing: outcome.passing ?? [] } });
    if (outcome.blocking && this.isEnforcing(this.requireTask(taskId))) {
      this.update(taskId, { isChecking: false });
      await this.waitAndRetry(taskId, outcome.blocking.kind, `A check failed in a way no code change can fix: ${outcome.blocking.detail}. Output: ${path}`, outcome.blocking.kind);
      await this.host.persist();
      return false;
    }
    // With phase 3 enforced, the progress judge decides after the verifier's report (finishReview).
    if (this.isEnforcing(this.requireTask(taskId))) return true;
    if (repeats + 1 < MAX_NO_PROGRESS_ROUNDS) return true;
    await this.recoverOrPark(taskId, "review", `The same checks failed ${repeats + 1} rounds in a row, so the developer is not making progress: ${outcome.failures.join("; ")}. Their output is ${path}`);
    await this.host.persist();
    return false;
  }

  private async startReview(taskId: string): Promise<void> {
    this.update(taskId, { stage: "reviewing", isChecking: true, reviewRunId: null, codeReviewRunId: null });
    await this.snapshotRound(taskId);
    const isPassing = await this.verify(taskId);
    this.update(taskId, { isChecking: false });
    if (!isPassing) return;
    const task = this.requireTask(taskId);
    const agent = this.host.requireAgent(this.currentStep(taskId).agentId);
    const directory = this.taskDirectory(taskId);
    const diffDirectory = join(directory, DIFF_DIRECTORY);
    await mkdir(diffDirectory, { recursive: true });
    const diffPaths: string[] = [];
    for (const runId of task.devRunIds) {
      const run = this.host.requireRun(runId);
      const project = this.host.requireProject(run.projectId);
      const diffPath = join(diffDirectory, `${project.name}.diff`);
      await writeFile(diffPath, await this.host.computeRunDiff(runId), "utf8");
      diffPaths.push(diffPath);
    }
    const reviewPath = join(directory, REVIEW_FILE);
    const proofDirectory = join(directory, PROOF_DIRECTORY);
    const qcDirectory = join(directory, QC_DIRECTORY);
    await mkdir(qcDirectory, { recursive: true });
    // Agent Fleet's own checks already failed: the work is not done whatever QC would find, so QC
    // waits for the next round and the developer gets the failing output straight away.
    if (this.isEnforcing(task) && task.verification && !task.verification.passed) {
      await this.skipQc(taskId, reviewPath);
      return;
    }
    const unfixed = await this.problemsStillThere(taskId);
    if (unfixed.length > 0) {
      await this.sendBackUnfixed(taskId, reviewPath, unfixed);
      return;
    }
    const criteria = this.criteriaFor(task);
    const fleetRun = this.fleetRunCriteriaOf(task);
    const fleetNumbers = new Set(fleetRun.map(({ number }) => number));
    // Acceptance commands belong to the home repository, so only its own gates stand in for them.
    const fleetCommands = new Set(fleetRun.flatMap(({ checks }) => checks.filter(({ projectId }) => projectId === task.homeProjectId).map(({ command }) => command)));
    const withGates = this.ownCriteriaWithGates(task).map(({ number }) => number);
    const forQc = criteria.map((criterion, index) => ({ number: index + 1, criterion })).filter(({ number }) => !fleetNumbers.has(number));
    const acceptance = task.acceptance.filter((command) => !fleetCommands.has(command));
    const plannedProofs = (task.proofPlan ?? []).filter((proof) => proof.command && !this.isFleetRun(task, proof.criterion) && proof.status !== "gate" && proof.status !== "passes");
    let carried = this.isEnforcing(task) && !task.qcFinalPass ? await this.carriedCriteria(taskId) : [];
    // Nothing left to test but what still passes: this is the last full pass already.
    const isAllCarried = forQc.length > 0 && carried.length >= forQc.length;
    if (isAllCarried) carried = [];
    this.update(taskId, { qcCarried: carried, ...(isAllCarried ? { qcFinalPass: true } : {}) });
    // The old report goes aside: a QC run that writes nothing must not be judged by it.
    await this.setReviewAside(taskId);
    // With completion criteria the step is a verification by an agent with no context of the work;
    // a task without criteria falls back to a review of the diff, and is never counted as proven.
    const isVerifier = criteria.length > 0;
    const prompt = [
      isVerifier
        ? `You are the verifier for agent-fleet task "${task.title}". You know nothing of how the work was done, and you must keep it that way: you get the task and the code, and you pass the task only when you reproduced every completion criterion yourself. Do not read the developer's notes or evidence (proof/, ${ROUNDS_FILE}, ${HANDOFF_FILE}), the plan, an earlier report or any diff; anything you did not see happen yourself does not count.`
        : `You are QC for agent-fleet task "${task.title}". You test the feature yourself, the way a tester does, and pass it only when every acceptance criterion really works.`,
      isVerifier || !task.planPath ? `The intent is the task:\n${task.description || task.title}` : `The intent is the plan at ${task.planPath}.`,
      acceptance.length > 0 ? `The task names these commands as part of its proof. Run each one yourself, once, in the developer's worktree, and quote its summary line; a command that fails or cannot run makes the verdict blocking: ${acceptance.map((command) => `\`${command}\``).join(", ")}.` : "",
      task.todayCheck ? `Before this task, Agent Fleet ran the acceptance commands on the target branch: ${task.todayCheck} A command that already passed there does not show this change on its own; pass a criterion only on evidence of the new behaviour.` : "",
      task.reopenNote ? `A person reopened this task after it was marked done, because:\n${task.reopenNote}\nThe diffs show only the work since then. Block if the note is not dealt with.` : "",
      task.decisions.length > 0 ? `${describeDecisions(task)}\nJudge the work against these decisions; following one is never a finding.` : "",
      task.verification
        ? `Agent Fleet ran the repository's gates and the task's acceptance commands itself, in the worktrees with the real .env. Their real output is ${task.verification.path}. ${task.verification.passed ? "They passed." : `These failed: ${task.verification.failures.join("; ")}. A failed check is always blocking.`}`
        : "",
      fleetRun.length > 0 ? `Agent Fleet judges these criteria itself, from its own run of the repository's gates, and writes their result into your report: do not test them, do not judge them and write no section for them anywhere in the report:\n${fleetRun.map(describeFleetRunCriterion).join("\n")}` : "",
      withGates.length > 0 ? `Criterion ${withGates.join(", ")} also asks for a gate: take that part from Agent Fleet's run above, and test everything else it asks for yourself. A green gate alone never passes it: test the behaviour it promises, and give as its Lệnh a command that shows that behaviour, not the gate.` : "",
      criteria.length > 0 && forQc.length === 0 ? `No other criterion is left for you. Check instead that what the task description asks for really works, write what you tried and saw, and block when it does not work.` : "",
      `Judge by this repository's own rules in ${TASK_GUIDE_NAMES} (inside the worktrees) when that file exists.`,
      "A repository rule you rely on must be quoted with its file and line; a rule you cannot quote does not exist, so never cite one from memory or from an earlier task. Whether the developer's test files stay in the repository is decided only by the task or such a quoted rule; when neither says, a test file being there or not is never a finding and never a reason to block.",
      isVerifier
        ? "Test every criterion yourself in the developer's worktree, on the code path the product really uses, for the exact case the criterion describes:"
        : `The developer's evidence is in ${proofDirectory} (proof.md and the files it names). Read it, but never pass a criterion on it alone: test every criterion yourself in the developer's worktree, on the code path the product really uses, for the exact case the criterion describes:`,
      `- anything a user sees: start the app in the background on a free port, open the page in that state and save a screenshot (the repository's own Playwright, or \`"${EDGE_PATH}" --headless=new --screenshot=<file> --window-size=1280,900 <url>\`), then open the image with Read and judge what it really shows;`,
      "- an API: call it with curl and keep the request and the full response;",
      "- behaviour with no screen or API: run a script that drives the real code and prints the input and the output.",
      `Save your own evidence in ${qcDirectory}: screenshots as \`<n>-<name>.png\`, outputs as text. Keep any script you write there, never in the repositories, and stop every server you started before you finish. Do not change any code.`,
      "Hashes, greps, counts and 'the answer is not empty' never prove a criterion, and a check that also passes on the code before the change proves nothing. Test each criterion with its own cases, run once; run a whole eval suite at most once. A difference within the spread an eval reports across runs, or of one case in a suite of dozens, is model noise and never a finding.",
      isVerifier ? "You do not review the code: the pull request review does that. Judge only whether each criterion works." : `Read the diffs too and block on a real bug they add, naming file and line. The changes, one diff per repository, are:\n${diffPaths.join("\n")}`,
      "The repositories with the changes applied are among the extra directories you can read; test there.",
      ...task.devRunIds.map((runId) => this.host.requireRun(runId).projectId).filter((projectId, index, all) => all.indexOf(projectId) === index).map((projectId) => describeTestAccounts(this.host.requireProject(projectId).name, this.host.testAccountsOf(projectId))),
      isVerifier ? describeAgent({ ...agent, skills: [] }, []) : describeAgent(agent, this.host.sharedSkillsOf(task.homeProjectId)),
      isVerifier ? "" : "Also check that the repositories still agree with each other (API contracts, shared types, env keys).",
      forQc.length > 0
        ? [
            `Start the report with a \`${PROOF_SECTION_HEADING}\` section, written in Vietnamese for the task's owner, who reads it first and must see at a glance what was promised and what really happened. For each criterion below, in this order:`,
            "`### <n>. <the criterion, word for word>`",
            "`**Kết quả:** Đạt` only when you saw it work yourself; `**Kết quả:** Chưa đạt` when it does not work or you could not show it; `**Kết quả:** Cần người làm` only when it needs what no agent can do on this machine (a key that is not in .env, a production server, a change under deploy/ or .github/).",
            "`**Đã thử:**` one plain sentence: what you did, for which case (who, signed in or not, which screen or request), without commands.",
            "`**Bằng chứng:**` what you saw. For a screen: the screenshot as `![<what it shows>](qc/<file>.png)` and one sentence on what is visible in it. For an API: a ```http block with the request and the response you got (shorten a long body, keep what the criterion needs). For a script: a ``` block with the input and the output, three to fifteen lines copied word for word, never written by you.",
            "`**Tệp:**` the file of your own output for this criterion, saved in the qc folder: `qc/<n>-<name>.json` for a response, `.txt` for a script's or command's output, `.png` for a screen (the screenshot above counts). Write the label and the path on a line of its own: the path is relative to the task folder, starting with `qc/`, never an absolute path; separate several with commas; backticks are optional. Copy the output into it as it came, never write it yourself. Your Bằng chứng quotes lines of this file only. A criterion with no such file is counted as not met, whatever you write. Example: **Tệp:** qc/1-check.txt",
            "Last, a small line: <sub>Lệnh: `<command>`</sub>: one command Agent Fleet runs again itself, from the worktree, to check your proof. It must need nothing you started by hand (it starts and stops any server it needs itself) and exit non-zero when the criterion does not work. For a screen, the repository's own Playwright test or script that opens it and asserts what the criterion shows. When no such command can exist, write <sub>Lệnh: không có</sub>: the person then checks your evidence before merging. Leave a blank line between the heading, Kết quả, Đã thử, Bằng chứng and Lệnh.",
            ...(plannedProofs.length > 0 ? [`At intake, Agent Fleet planned these commands, which failed on the target branch before the change; use each as your Lệnh when it checks its criterion, or give a better one: ${plannedProofs.map((proof) => `${proof.criterion} → \`${proof.command}\``).join("; ")}`] : []),
            "Any `Chưa đạt` makes the verdict blocking; say right under it what the developer must make work. The criteria:",
            ...forQc.filter(({ criterion }) => !carried.includes(criterion)).map(({ number, criterion }) => `${number}. ${criterion}`),
            ...(carried.length > 0 ? [`Do not test these again and write no section for them: Agent Fleet ran their proof from the last round again and it still passes, so their earlier sections are kept: ${carried.join("; ")}`] : []),
          ].join("\n")
        : "",
      forQc.length > 0
        ? [
            `Then a \`${USER_TEST_HEADING}\` section, in plain Vietnamese for a product owner or tester who will check the feature on the deployed app after it merges, without any command. For each criterion, in the same order: \`### <n>. <the criterion in a few words>\`, then these lines:`,
            "- `Ở đâu:` the environment (dev or staging after deploy), the app or screen, and whether the user is signed in;",
            "- `Vai:` the role and which test account to sign in with, by its role name only (never a phone number, password or token);",
            "- `Bước:` numbered steps of what to tap or type; for a chat, the exact messages to send, word for word, as you sent them yourself;",
            "- `Đúng:` what the person must see when it works, concrete (the words, numbers or screen it shows);",
            "- `Sai:` what they would see if it is broken;",
            "- `- [ ] Đã kiểm` as the last line.",
            "Use only steps you followed yourself and results you saw; this section never makes the verdict blocking.",
          ].join("\n")
        : "",
      `Then a \`${PERSON_TODO_HEADING}\` section: only what no agent can do on this machine, one \`- \` line each saying exactly what the person must do, or \`- None\`. It never makes the verdict blocking. ${PERSON_TODO_LABELS_INSTRUCTION}`,
      `Write your report to exactly ${reviewPath}.`,
      "Block only on what a developer can fix with the tools it has; never block on something only a person can do.",
      RERUN_INSTRUCTION,
      BLOCKING_RULES,
      "Just before the verdict, write one line `Summary: <one or two short sentences in Vietnamese, in plain words for the task's owner: what does not work yet and why it matters, or that every criterion works>`; no file paths or jargon there.",
      "The last line of the report must be exactly `Verdict: blocking` if anything must be fixed before this work is gathered, otherwise `Verdict: clear`.",
      "You run unattended: never ask questions.",
    ]
      .filter(Boolean)
      .join("\n");
    const devWorktrees = task.devRunIds.map((runId) => this.host.requireRun(runId).worktreePath).filter((path): path is string => path !== null);
    const run = await this.startRun({ taskId, role: "review", projectId: task.homeProjectId, agentId: agent.id, prompt, instructions: null, goalRounds: null, reuseRunId: null, extraDirs: [directory, ...devWorktrees] });
    this.update(taskId, { stage: "reviewing", reviewRunId: run.id, reviewPath: null, reviewVerdict: null, reviewSummary: null });
    await this.host.persist();
  }

  // Keeps QC's last real report, whose sections later rounds may take over; the note of a round where
  // QC did not run is not one.
  private async setReviewAside(taskId: string): Promise<void> {
    const directory = this.taskDirectory(taskId);
    const reviewPath = join(directory, REVIEW_FILE);
    const current = await readOptional(reviewPath);
    if (current === null) return;
    if (current.includes(QC_SKIPPED_MARKER)) await rm(reviewPath, { force: true });
    else await rename(reviewPath, join(directory, PREVIOUS_REVIEW_FILE));
  }

  private async skipQc(taskId: string, reviewPath: string): Promise<void> {
    const task = this.requireTask(taskId);
    const failures = task.verification?.failures ?? [];
    const failedCriteria = this.failedFleetRunCriteria(task);
    await this.setReviewAside(taskId);
    await writeFile(reviewPath, [
      QC_SKIPPED_MARKER,
      "# Agent Fleet: kiểm thật fail, QC chưa chạy vòng này",
      "",
      `Agent Fleet tự chạy gate và lệnh nghiệm thu, và chúng fail, nên việc chưa xong dù QC có thấy gì; QC sẽ kiểm khi chúng pass. Lỗi: ${failures.join("; ")}`,
      `Output đầy đủ: ${task.verification?.path ?? ""}`,
      ...(failedCriteria.length > 0 ? ["", "Tiêu chí Agent Fleet tự chạy và chưa đạt:", "", ...failedCriteria.map(({ number, criterion }) => `- Tiêu chí ${number}: ${criterion}`)] : []),
      "",
      `Summary: Kiểm thật của Agent Fleet fail: ${failures.join("; ")}.`,
      "Verdict: blocking",
      "",
    ].join("\n"), "utf8");
    this.update(taskId, { qcCarried: [] });
    await this.finishReview(taskId);
  }

  // Criteria met last round whose proof command Agent Fleet can run again and still passes: QC does
  // not test them again this round.
  private async carriedCriteria(taskId: string): Promise<string[]> {
    const task = this.requireTask(taskId);
    const last = task.ledger.at(-1);
    const strong = (task.proofChecks ?? []).filter((check) => check.strength === "rerun" && check.command && last?.met.some((criterion) => criterionKey(criterion) === criterionKey(check.criterion)));
    if (strong.length === 0) return [];
    const ranThisRound = this.homeChecksPassed(task);
    const toRun = [...new Set(strong.map((check) => check.command ?? "").filter((command) => !ranThisRound.has(command)))];
    const results = new Map((await this.host.runInHomeWorktree(taskId, toRun).catch(() => [])).map((result) => [result.command, result]));
    const stillPassing = new Set(strong.filter((check) => ranThisRound.has(check.command ?? "") || isCleanPass(results.get(check.command ?? ""))).map((check) => criterionKey(check.criterion)));
    // By the task's own wording: QC may have shortened a criterion in its heading.
    return this.criteriaFor(task).filter((criterion) => stillPassing.has(criterionKey(criterion)) && !this.isFleetRun(task, criterion));
  }

  // QC wrote sections only for the criteria it tested; the kept ones come back from its last report.
  private async mergeCarried(taskId: string, reviewPath: string): Promise<void> {
    const carried = this.requireTask(taskId).qcCarried ?? [];
    if (carried.length === 0) return;
    const current = await readOptional(reviewPath);
    const previous = await readOptional(join(this.taskDirectory(taskId), PREVIOUS_REVIEW_FILE));
    if (!current || !previous || current.includes(QC_SKIPPED_MARKER)) return;
    const keptKeys = new Set(carried.map(criterionKey));
    const blocks = (acceptanceProofOf(previous) ?? "").split(/^(?=###\s)/m).filter((block) => keptKeys.has(criterionKey((block.split("\n")[0] ?? "").replace(/^###\s*/, ""))));
    if (blocks.length === 0) return;
    const kept = blocks.map((block) => `${block.trimEnd()}\n\n_(giữ từ vòng trước: Agent Fleet chạy lại lệnh của QC và vẫn pass)_`);
    await writeFile(reviewPath, insertProofBlocks(current, kept), "utf8");
  }

  // The criteria the gates prove get their section from Agent Fleet's own run, never from QC's word.
  private async writeFleetRunProof(taskId: string, reviewPath: string): Promise<void> {
    const task = this.requireTask(taskId);
    const graded = this.gradeFleetRunCriteria(task);
    if (graded.length === 0) return;
    const report = await readOptional(reviewPath);
    if (!report?.trim() || report.includes(QC_SKIPPED_MARKER)) return;
    const passing = new Set(task.verification?.passing ?? []);
    const blocks = graded.map(({ number, criterion, checks, isMet }) => {
      const results = checks.map(({ projectId, command }) => ({ repository: this.host.requireProject(projectId).name, command })).map(({ repository, command }) => `- ${repository}: \`${command}\`: ${passing.has(checkName(repository, command)) ? "pass" : "không pass"}`);
      return [`### ${number}. ${criterion}`, `**Kết quả:** ${isMet ? "Đạt" : "Chưa đạt"}`, "**Đã thử:** Agent Fleet tự chạy lệnh kiểm chung của repository sau khi developer làm xong.", `**Bằng chứng:**\n\n${results.join("\n")}`, `Output đầy đủ nằm trong \`${VERIFICATION_FILE}\` của task.`].join("\n\n");
    });
    await writeFile(reviewPath, insertProofBlocks(withoutProofBlocks(report, graded.map(({ criterion }) => criterion)), blocks), "utf8");
  }

  // QC did not run, so what it found last round still stands; the gates did run, so theirs is new.
  private proofChecksWithoutQc(task: Task): ProofCheck[] {
    const graded = this.gradeFleetRunCriteria(task);
    const keys = new Set(graded.map(({ criterion }) => criterionKey(criterion)));
    return [...(task.proofChecks ?? []).filter((check) => !keys.has(criterionKey(check.criterion))), ...graded.filter(({ isMet }) => isMet).map(fleetRunProofCheck)];
  }

  // QC proved the behaviour; one code review of the diff, on another model when set, looks at what
  // QC does not: bugs outside the criteria, security, contracts between repositories.
  private awaitsCodeReview(task: Task): boolean {
    const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
    return this.antiStuckOf(task).codeReview && this.isEnforcing(task) && criteria.length > 0 && !task.codeReviewed && hasReviewStep(task);
  }

  private async startCodeReview(taskId: string): Promise<boolean> {
    const task = this.requireTask(taskId);
    const reviewStep = task.steps.find((step) => step.role === "review");
    if (!reviewStep || !this.awaitsCodeReview(task)) return false;
    const directory = this.taskDirectory(taskId);
    const path = join(directory, CODE_REVIEW_FILE);
    const diffs = task.devRunIds.map((runId) => join(directory, DIFF_DIRECTORY, `${this.host.requireProject(this.host.requireRun(runId).projectId).name}.diff`));
    const worktrees = task.devRunIds.map((runId) => this.host.requireRun(runId).worktreePath).filter((worktree): worktree is string => worktree !== null);
    const prompt = [
      `You are the code reviewer for agent-fleet task "${task.title}". QC already proved every acceptance criterion works; you do not test the feature.`,
      `Read the change, one diff per repository: ${diffs.join(", ")}, and the code around it in the worktrees: ${worktrees.join(", ")}.`,
      "Block only on: a real bug the change adds (name the file, the line and the input that breaks it); a security problem (a secret in code, injection, a missing permission check); a contract the repositories no longer agree on (an API, a shared type, an env key); a rule of this repository you can quote with its file and line. Style, naming and taste never block; list them under `## Gợi ý` if they help.",
      `Write your report to exactly ${path} in Vietnamese for the task's owner: each blocking finding with its file and line, then \`## Gợi ý\`. End with \`Summary: <one or two plain sentences>\` and \`Verdict: clear|blocking\`.`,
      describeAssumptions(task),
      RERUN_INSTRUCTION,
      "Do not change any code. You run unattended: never ask questions.",
    ].filter(Boolean).join("\n");
    if (existsSync(path)) await rename(path, join(directory, PREVIOUS_CODE_REVIEW_FILE));
    const run = await this.startRun({ taskId, role: "review", projectId: task.homeProjectId, agentId: reviewStep.agentId, prompt, instructions: null, goalRounds: null, reuseRunId: null, extraDirs: [directory, ...worktrees], model: this.codeReviewModelOf(task) });
    this.update(taskId, { stage: "reviewing", codeReviewRunId: run.id });
    await this.host.persist();
    return true;
  }

  // A second pair of eyes should not be the same model that wrote the code: the model set for it,
  // else one that differs from what the developers really ran on.
  private codeReviewModelOf(task: Task): string | null {
    const settings = this.antiStuckOf(task);
    if (settings.codeReviewModel) return settings.codeReviewModel;
    const used = task.devRunIds.map((runId) => this.host.requireRun(runId)).map((run) => (run.modelUsed ?? run.model ?? "").toLowerCase()).filter(Boolean);
    if (used.length === 0) return null;
    const candidates = [settings.escalationModel, ...CODE_REVIEW_MODELS].filter((model): model is string => Boolean(model));
    return candidates.find((candidate) => used.every((model) => !model.includes(candidate.toLowerCase()))) ?? null;
  }

  private async finishCodeReview(taskId: string): Promise<void> {
    const path = join(this.taskDirectory(taskId), CODE_REVIEW_FILE);
    const report = (await this.readMasked(path)) ?? "";
    const verdict = readReviewVerdict(report);
    const task = this.requireTask(taskId);
    this.update(taskId, { codeReviewRunId: null });
    if (verdict === null) {
      // No report or no verdict is not a pass: review again once, then leave the code to a person.
      const missing = task.missingReports ?? { codeReview: 0, qc: 0 };
      if (missing.codeReview < MAX_MISSING_REPORTS) {
        this.update(taskId, { missingReports: { ...missing, codeReview: missing.codeReview + 1 } });
        if (await this.startCodeReview(taskId)) return;
      }
      this.update(taskId, { codeReviewed: true, isCodeUnreviewed: true, personTodos: mergePersonTodos(task.personTodos, ["[before-merge] Đọc code trước khi merge: lượt review code kết thúc hai lần mà không có kết luận, nên chưa ai review code này."]) });
      await this.finishStep(taskId);
      return;
    }
    if (verdict !== "blocking") {
      this.update(taskId, { codeReviewed: true, reviewReturns: null });
      await this.finishStep(taskId);
      return;
    }
    const blocks = (task.codeReviewBlocks ?? 0) + 1;
    const summary = SUMMARY_PATTERN.exec(report)?.[1]?.trim() ?? "Review code thấy lỗi phải sửa.";
    this.update(taskId, { codeReviewBlocks: blocks, reviewVerdict: "blocking", reviewSummary: `Review code: ${summary}` });
    this.countReviewReturn(taskId, report, [], "code");
    if (await this.changeCourseOnSameProblem(taskId, path)) {
      await this.host.persist();
      return;
    }
    const isSameProblem = (this.requireTask(taskId).reviewReturns?.count ?? 0) >= DIAGNOSE_AT_RETURN;
    if (blocks >= MAX_CODE_REVIEW_BLOCKS && !isSameProblem) {
      // Two rounds of code review findings: the work lands, with the findings for the person.
      this.update(taskId, { codeReviewed: true, personTodos: mergePersonTodos(task.personTodos, [`[before-merge] Xem các lỗi review code còn lại trước khi merge: ${summary} (code-review.md)`]) });
      await this.finishStep(taskId);
      return;
    }
    await this.startFixRound(taskId, path);
  }

  private countReviewReturn(taskId: string, report: string, commands: readonly string[], by: "qc" | "code"): void {
    this.update(taskId, { reviewReturns: countReturn(this.requireTask(taskId).reviewReturns, report, commands, by) });
  }

  // Returns whether the task goes another way than one more fix round.
  private async changeCourseOnSameProblem(taskId: string, reportPath: string): Promise<boolean> {
    const task = this.requireTask(taskId);
    const returns = task.reviewReturns;
    if (!returns || returns.count < DIAGNOSE_AT_RETURN || task.devRunIds.length === 0) return false;
    const reason = `Reviews sent this back ${returns.count} times in a row for the same problem (last report: ${reportPath}): ${task.reviewSummary ?? "see the report"}`;
    if (!this.isEnforcing(task)) {
      await this.noteShadow(taskId, `would change course: ${reason}`);
      return false;
    }
    if (returns.count >= STOP_AT_RETURN) {
      await this.finishAsDraft(taskId, "stalled", reason, await this.sameProblemLine(task, returns));
      return true;
    }
    if (task.diagnosesUsed >= MAX_DIAGNOSES || task.diagnosisCount >= MAX_DIAGNOSES) return false;
    this.update(taskId, { ladderStep: 0, reviewReturns: { ...returns, isDiagnosed: true } });
    await this.recoverOrPark(taskId, "review", `${reason}. Patching the reported cases did not work: find the root cause and propose a different approach that covers the whole kind of problem, not another special case.`);
    return true;
  }

  private async sameProblemLine(task: Task, { count, isDiagnosed }: ReviewReturns): Promise<string> {
    const diagnosis = isDiagnosed ? await this.readMasked(join(this.taskDirectory(task.id), DIAGNOSIS_FILE)) : null;
    const cause = SUMMARY_PATTERN.exec(diagnosis ?? "")?.[1]?.trim();
    return `Cùng một lỗi đã bị review trả lại ${count} lần liền: ${task.reviewSummary ?? "xem báo cáo review"}${cause ? ` Nguyên nhân gốc theo chẩn đoán: ${cause}` : ""} Đề xuất: đổi cách làm hoặc nới yêu cầu cho phần này, rồi trả lời để agent chạy tiếp.`;
  }

  // The commands of the last blocking review, run once on the fix. A command can be wrong itself, so
  // the round after that goes to review whatever they say.
  private async problemsStillThere(taskId: string): Promise<string[]> {
    const task = this.requireTask(taskId);
    const returns = task.reviewReturns;
    // The commands do not say which repository they belong to, so only a task in one is rechecked.
    if (!returns || returns.isRerun || !this.isEnforcing(task) || task.devRunIds.length !== 1) return [];
    this.update(taskId, { reviewReturns: { ...returns, isRerun: true } });
    const allowed = this.developerOf(task)?.commandAllowlist ?? [];
    const results = await this.host.runInHomeWorktree(taskId, returns.commands.filter((command) => isSafeToRerun(command) && isCommandAllowed(command, allowed)).slice(0, MAX_RERUN_COMMANDS), RERUN_TIMEOUT_MS).catch(() => []);
    return results
      .filter((result) => isFailure(result) && !result.isTimedOut && classifyCheckFailure(result) === "code")
      .map((result) => `\`${result.command}\` (exit ${result.exitCode}): ${result.tail.trim().split(/\r?\n/).slice(-8).join(" / ").slice(0, 900)}`);
  }

  private async sendBackUnfixed(taskId: string, reviewPath: string, problems: readonly string[]): Promise<void> {
    const report = (await this.readMasked(reviewPath)) ?? "";
    const codeReview = (await this.readMasked(join(this.taskDirectory(taskId), CODE_REVIEW_FILE))) ?? "";
    await this.setReviewAside(taskId);
    await writeFile(reviewPath, [
      QC_SKIPPED_MARKER,
      "# Agent Fleet: lỗi review đã báo vẫn còn, chưa review lại",
      "",
      "Summary: Lỗi lần review trước báo vẫn còn, Agent Fleet chạy lại thì vẫn thấy.",
      "",
      "Agent Fleet chạy lại các lệnh tái hiện lỗi của lần review trước trên code vừa sửa, và chúng vẫn fail:",
      "",
      ...problems.map((problem) => `- ${problem}`),
      "",
      "Tìm nguyên nhân chung của các lỗi này rồi sửa tới gốc. Nếu lệnh đòi điều trái với yêu cầu của task, ghi rõ vì sao vào ghi chú bàn giao: lần sau review sẽ xét lại.",
      "",
      "Báo cáo của lần review trước:",
      "",
      report.includes(QC_SKIPPED_MARKER) || !/Verdict:\s*blocking/i.test(report) ? codeReview : report,
      "",
      "Verdict: blocking",
      "",
    ].join("\n"), "utf8");
    this.update(taskId, { qcCarried: [] });
    await this.finishReview(taskId);
  }

  // One page with where the task stands, for the app's first tab; rebuilt from the task each time.
  private summaryOf(task: Task): string {
    const budget = this.budgetOf(task);
    const directory = this.taskDirectory(task.id);
    const last = task.ledger.at(-1);
    const lines = [
      `# ${task.title}`,
      "",
      `- **Đang ở:** ${task.stage}${task.stopKind ? ` (dừng: ${task.stopKind})` : ""}${task.isRetryable && task.nextAttemptAt ? `, tự thử lại lúc ${task.nextAttemptAt}` : ""}`,
      `- **Đã dùng:** ${budgetLine(task, budget)}`,
      last ? `- **Vòng gần nhất:** ${last.round}: ${last.judgement || "chưa chấm"}` : "- **Vòng gần nhất:** chưa có",
      task.failureSummary ? `- **Vì sao dừng:** ${task.failureSummary}` : "",
      task.needsPerson ? `- **Cần bạn:** ${task.needsPerson}` : "",
      "",
      "## Tiêu chí",
      "",
      ...(task.proofChecks && task.proofChecks.length > 0
        ? task.proofChecks.map((check) => `- ${check.strength === "rerun" ? "Đạt (Agent Fleet chạy lại, pass)" : check.strength === "weak" ? "Cần bạn kiểm" : "Chưa đạt"}: ${check.criterion}`)
        : (last ? [...last.met.map((criterion) => `- Đạt: ${criterion}`), ...last.notMet.map((criterion) => `- Chưa đạt: ${criterion}`)] : ["- Chưa kiểm."])),
      ...(task.personTodos.length > 0 ? ["", "## Việc cần bạn", "", ...task.personTodos.map((todo) => `- ${SUMMARY_TODO_PREFIXES[readPersonTodo(todo).kind]}${personTodoText(todo)}`)] : []),
      ...(task.questions.length > 0 ? ["", "## Giả định developer đã chọn", "", ...task.questions.map((question) => `- ${question.question} → ${question.assumed} (${question.impact})`)] : []),
      "",
      "## Chi tiết",
      "",
      ...[["Các vòng", ROUNDS_FILE], ["Báo cáo dừng", STOP_FILE], ["QC", REVIEW_FILE], ["Review code", CODE_REVIEW_FILE], ["Chẩn đoán", DIAGNOSIS_FILE]].filter(([, file]) => existsSync(join(directory, file ?? ""))).map(([name, file]) => `- ${name}: \`${join(directory, file ?? "")}\``),
    ];
    return `${lines.filter((line, index, all) => line !== "" || all[index - 1] !== "").join("\n")}\n`;
  }

  private async finishReview(taskId: string): Promise<void> {
    const reviewPath = join(this.taskDirectory(taskId), REVIEW_FILE);
    await this.mergeCarried(taskId, reviewPath);
    await this.writeFleetRunProof(taskId, reviewPath);
    const review = await this.readMasked(reviewPath);
    if (!review?.trim() && this.isEnforcing(this.requireTask(taskId))) {
      const missing = this.requireTask(taskId).missingReports ?? { codeReview: 0, qc: 0 };
      if (missing.qc < MAX_MISSING_REPORTS) {
        // QC ended without a report: that says nothing about the work, so QC runs again, once.
        this.update(taskId, { missingReports: { ...missing, qc: missing.qc + 1 } });
        await this.startReview(taskId);
        return;
      }
    }
    if (review?.trim()) this.update(taskId, { missingReports: { codeReview: this.requireTask(taskId).missingReports?.codeReview ?? 0, qc: 0 } });
    const reviewVerdict = review ? readReviewVerdict(review) : null;
    const reviewSummary = review ? (SUMMARY_PATTERN.exec(review)?.[1]?.trim() ?? null) : null;
    const verification = this.requireTask(taskId).verification;
    const isCheckFailing = verification !== null && !verification.passed;
    const task0 = this.requireTask(taskId);
    const proofGap = review ? proofGapOf(review, task0.criteria.length > 0 ? task0.criteria : criteriaOf(task0.description)) : null;
    const isQcSkipped = review?.includes(QC_SKIPPED_MARKER) === true;
    const proofChecks = isQcSkipped ? this.proofChecksWithoutQc(task0) : review ? await this.checkProofs(taskId, review) : [];
    const rerunFailed = proofChecks.filter((check) => check.strength === "failed");
    if (rerunFailed.length > 0 && review) await appendFile(reviewPath, `\n\n## Agent Fleet chạy lại\n\nQC ghi Đạt, nhưng Agent Fleet chạy lại lệnh của QC thì fail, nên các tiêu chí này chưa đạt:\n\n${rerunFailed.map((check) => `- ${check.criterion}: \`${check.command ?? ""}\` — ${check.detail}`).join("\n")}\n`, "utf8");
    const verdict = isCheckFailing || proofGap || rerunFailed.length > 0 ? "blocking" : reviewVerdict;
    const summary = isCheckFailing && reviewVerdict === "clear"
      ? `Review không thấy lỗi, nhưng kiểm thật của Agent Fleet vẫn fail: ${verification.failures.join("; ")}`
      : proofGap && reviewVerdict === "clear"
        ? `Chưa có bằng chứng cho từng tiêu chí: ${proofGap}`
        : rerunFailed.length > 0 && reviewVerdict === "clear"
          ? `QC ghi Đạt, nhưng chạy lại lệnh của QC thì fail: ${rerunFailed.map((check) => check.criterion).join("; ")}`
          : reviewSummary;
    this.update(taskId, { proofChecks, suspectChanges: await this.suspectChangesIn(taskId) });
    this.update(taskId, { reviewPath: review?.trim() ? reviewPath : null, reviewVerdict: verdict, reviewSummary: summary || null });
    if (review) this.update(taskId, { personTodos: mergePersonTodos(task0.personTodos, personTodosOf(review)) });
    const judgement = await this.recordRound(taskId, review ?? "", verdict, new Set(rerunFailed.map((check) => check.criterion)));
    if (verdict === "clear") {
      // QC runs again after every fix, so its clear says nothing about what the code review found.
      if (this.requireTask(taskId).reviewReturns?.by !== "code") this.update(taskId, { reviewReturns: null });
      const weak = proofChecks.filter((check) => check.strength === "weak");
      if (weak.length > 0) this.update(taskId, { personTodos: mergePersonTodos(this.requireTask(taskId).personTodos, weak.map((check) => `Kiểm tay tiêu chí "${check.criterion}": ${check.detail}`)) });
      const weakKeys = new Set(weak.map((check) => criterionKey(check.criterion)));
      const unlisted = manualCriteriaOf(this.requireTask(taskId)).filter((criterion) => !weakKeys.has(criterionKey(criterion)));
      if (unlisted.length > 0) this.update(taskId, { personTodos: mergePersonTodos(this.requireTask(taskId).personTodos, unlisted.map((criterion) => `Kiểm tay tiêu chí "${criterion}": ${MANUAL_DETAIL}`)) });
      const suspects = this.requireTask(taskId).suspectChanges ?? [];
      if (suspects.length > 0) this.update(taskId, { personTodos: mergePersonTodos(this.requireTask(taskId).personTodos, suspects.map(suspectTodoOf)) });
      // Some criteria were kept from earlier rounds: QC tests everything once more, in full, before
      // the task is done.
      if ((this.requireTask(taskId).qcCarried ?? []).length > 0) {
        this.update(taskId, { qcFinalPass: true, qcCarried: [] });
        await this.startReview(taskId);
        return;
      }
      this.update(taskId, { qcFinalPass: false });
      if (await this.startCodeReview(taskId)) return;
      await this.finishStep(taskId);
      return;
    }
    this.update(taskId, { qcFinalPass: false });
    if (await this.waitForClaimHolder(taskId)) {
      await this.host.persist();
      return;
    }
    if (!isQcSkipped && !isCheckFailing && review?.trim()) {
      const failed = criterionProofsOf(acceptanceProofOf(review) ?? "").filter((proof) => proof.result === "not-met");
      this.countReviewReturn(taskId, review, failed.flatMap((proof) => (proof.command ? [proof.command] : [])), "qc");
      if (await this.changeCourseOnSameProblem(taskId, reviewPath)) {
        await this.host.persist();
        return;
      }
    }
    if (!(await this.decideNextRound(taskId, judgement))) {
      await this.host.persist();
      return;
    }
    const task = this.requireTask(taskId);
    const limit = this.host.maxReviewRounds(task.homeProjectId);
    if (task.reviewRound + 1 >= limit) {
      await this.recoverOrPark(taskId, "review", `The review was still ${verdict ?? "without a verdict"} after ${limit} round(s); the last report is ${reviewPath}`);
      await this.host.persist();
      return;
    }
    await this.startFixRound(taskId, reviewPath);
  }

  private async startFixRound(taskId: string, reviewPath: string): Promise<void> {
    const task = this.requireTask(taskId);
    const devStep = task.steps.find((step) => step.role === "dev");
    if (!devStep) throw new TaskError(`Task ${taskId} has no Develop step to send the review back to`);
    if (this.stopIfGoalTooLong(taskId)) {
      await this.host.persist();
      return;
    }
    if (!(await this.beginRound(taskId, task.devRunIds.map((runId) => this.host.requireRun(runId).projectId), task.devRunIds))) {
      await this.host.persist();
      return;
    }
    const round = this.requireTask(taskId).spent.rounds;
    const ladder = this.ladderOf(this.requireTask(taskId));
    const stepAgent = this.host.requireAgent(devStep.agentId);
    const directory = this.taskDirectory(taskId);
    await mkdir(join(directory, PROOF_DIRECTORY), { recursive: true });
    const replacements = new Map<string, string>();
    for (const previousId of task.devRunIds) {
      const previous = this.host.requireRun(previousId);
      const project = this.host.requireProject(previous.projectId);
      const agent = this.host.devAgentFor(project.id) ?? stepAgent;
      const strongerModel = this.modelAfterDiagnosis(this.requireTask(taskId), previous);
      const goal = this.goalFor(task, project);
      const instructions = [
        `You are the developer for agent-fleet task "${task.title}" in repository ${project.name}, round ${task.reviewRound + 2}.`,
        `QC tested the feature and found problems. Their report is ${reviewPath}: make every criterion marked Chưa đạt work, and fix every finding that concerns ${project.name}, and any class of bug it names, in every place it occurs. Ignore findings about other repositories. Then make fresh evidence for the criteria you touched in ${join(directory, PROOF_DIRECTORY)} and update proof.md there.`,
        "Your earlier work is already in this worktree; build on it rather than starting over.",
        describeRerunCommands(task),
        task.verification ? `Agent Fleet ran the repository's gates itself; their real output is ${task.verification.path}. ${task.verification.passed ? "They passed." : `These failed and must pass: ${task.verification.failures.join("; ")}.`}` : "",
        this.describeFailedFleetRun(task),
        this.describeRounds(this.requireTask(taskId)),
        handoffInstruction(join(directory, HANDOFF_FILE), round),
        describeDecisions(task),
        this.describeChecks(task, project.id),
        describeTestAccounts(project.name, this.host.testAccountsOf(project.id)),
        describeAgent(agent, this.host.sharedSkillsOf(project.id)),
        BLOCKED_AND_QUESTIONS_INSTRUCTION,
        "You run unattended: never ask questions. Do not try to run git; agent-fleet commits and gathers your work.",
      ].join("\n");
      const run = await this.startRun({
        taskId,
        role: "dev",
        projectId: project.id,
        agentId: agent.id,
        prompt: goal ? `/goal ${goal}` : instructions,
        instructions: goal ? `${instructions}\n${GOAL_VERDICT_INSTRUCTION}` : null,
        goalRounds: goal ? (task.goal?.rounds ?? DEFAULT_GOAL_ROUNDS) : null,
        reuseRunId: previousId,
        extraDirs: [directory],
        model: ladder.model ?? strongerModel,
        resumeSessionId: strongerModel ? null : this.resumableSession(this.requireTask(taskId), previous),
      });
      replacements.set(previousId, run.id);
    }
    this.update(taskId, {
      stage: "developing",
      reviewRound: task.reviewRound + 1,
      devRunIds: task.devRunIds.map((runId) => replacements.get(runId) ?? runId),
      fixRunIds: [...replacements.values()],
    });
    await this.host.persist();
  }

  private async recoverOrPark(taskId: string, kind: TaskRecovery["kind"], reason: string): Promise<void> {
    const task = this.requireTask(taskId);
    const usedEveryDiagnosis = task.diagnosisCount >= MAX_DIAGNOSES || (this.isEnforcing(task) && task.diagnosesUsed >= MAX_DIAGNOSES);
    if (usedEveryDiagnosis || task.devRunIds.length === 0) {
      this.stopForAutomaticFix(taskId, task.diagnosisNote ? `${reason}\nLast diagnosis: ${task.diagnosisNote}` : reason);
      return;
    }
    try {
      await this.startDiagnosis(taskId, kind, reason);
    } catch (error) {
      this.host.reportError(`Could not diagnose task ${taskId}`, error);
      this.update(taskId, { failureSummary: null });
      this.stopForAutomaticFix(taskId, `${reason}\nThe diagnosis could not start: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async startDiagnosis(taskId: string, kind: TaskRecovery["kind"], reason: string): Promise<void> {
    const task = this.requireTask(taskId);
    const directory = this.taskDirectory(taskId);
    const conflicted = kind === "landing" ? await this.host.prepareConflictResolution(taskId) : [];
    const evidencePath = join(directory, CHECK_EVIDENCE_FILE);
    await writeFile(evidencePath, `# Checks for "${task.title}"\n\n${await this.host.compareChecks(taskId)}\n`, "utf8");
    const devStep = task.steps.find((step) => step.role === "dev");
    const agent = this.host.devAgentFor(task.homeProjectId) ?? (devStep ? this.host.requireAgent(devStep.agentId) : undefined);
    if (!agent) throw new TaskError(`Task ${taskId} has no developer to diagnose with`);
    const devWorktrees = task.devRunIds.map((runId) => this.host.requireRun(runId).worktreePath).filter((path): path is string => path !== null);
    const diagnosisPath = join(directory, DIAGNOSIS_FILE);
    await rm(diagnosisPath, { force: true });
    const verificationPath = await this.writeVerification(taskId, await this.host.verify(taskId, this.requiredGatesOf(this.requireTask(taskId))));
    const developerLogPath = join(directory, DEVELOPER_LOG_FILE);
    await writeFile(developerLogPath, `# What the developer's last run did, newest last\n\n${this.host.maskSecrets(await this.host.developerLogOf(taskId))}\n`, "utf8");
    const prompt = [
      `You are the diagnostician for agent-fleet task "${task.title}". It is about to stop because: ${reason}`,
      `The developer's last run, as a log of what it said and ran, newest last: ${developerLogPath}. Every claim you make about what the developer could or could not do (reach a service, use a key or a database, run a command) must quote the line of that log or of Agent Fleet's own output that shows it; when the log shows the developer did something, never say it could not.`,
      task.planPath ? `The intent is the plan at ${task.planPath}.` : `The intent is the task:\n${task.description || task.title}`,
      `The allowed checks were just run twice in the same environment, in the task's worktree and at the base commit without the task's changes: ${evidencePath}`,
      verificationPath ? `The task's acceptance commands and the repository's gates, run by Agent Fleet itself just now in the task's worktree: ${verificationPath}` : "",
      "Treat what the developer reported (passed, PASS, done, works) as unverified. Trust only output Agent Fleet ran itself and what you read in the code, and say so plainly when that output contradicts the developer.",
      `Judge the proof by this repository's own rules in ${TASK_GUIDE_NAMES} (inside the worktrees) when that file exists.`,
      task.reviewPath ? `The last review report is ${task.reviewPath}.` : "",
      `The task's worktrees, with its changes, are among the extra directories you can read: ${devWorktrees.join(", ")}`,
      describeFeatureWorktree(task),
      conflicted.length > 0 ? `agent-fleet merged ${task.stack ? "the branch this work goes into" : "the feature's integration branch"} into the worktree and left conflict markers in: ${conflicted.join(", ")}` : "",
      task.diagnosisNote ? `An earlier diagnosis said: ${task.diagnosisNote}. Its approach did not work; find a different one.` : "",
      task.ledger.length > 0 ? `What each round changed, met and failed, and what the developers tried that did not work, as Agent Fleet recorded it from their runs: ${join(directory, ROUNDS_FILE)}. Do not propose an approach listed there as tried.` : "",
      "Find the root cause; do not restate the symptom. A check that fails at the base commit too, or fails because of a missing file, path, service, credential or setting, is an environment or pre-existing problem, not the task's code.",
      `Write your report to exactly ${diagnosisPath}: the root cause with evidence (file and line, output lines), then a "## Next approach" section with a concrete plan the developer has not tried. Never include secret values.`,
      FAILURE_RULES,
      this.mayLetReviewDecide(task, kind) ? `Agent Fleet runs ${commandsOf(this.ownCriteriaWithGates(task))} itself after the developer's session, and the review sees that output. When the only thing the goal check still missed is that output, and nobody has to choose anything about the task, write the line \`Only gate output missing: yes\` just before the Summary line, with \`Needed: nothing\`. In every other case write \`Only gate output missing: no\`.` : "",
      "End the report with exactly three lines: `Summary: <one or two short sentences in Vietnamese, in plain words for the task's owner: what went wrong and what they need to do; no file paths, command output or jargon>`, then `Needed: <exactly what a person must do, or nothing for code and conflict>`, then `Diagnosis: code|conflict|environment|permission|spec`.",
      "Do not change any code. You run unattended: never ask questions.",
    ]
      .filter(Boolean)
      .join("\n");
    const run = await this.startRun({ taskId, role: "diagnose", projectId: task.homeProjectId, agentId: agent.id, prompt, instructions: null, goalRounds: null, reuseRunId: null, extraDirs: [directory, ...devWorktrees] });
    this.update(taskId, { stage: "developing", diagnosisCount: task.diagnosisCount + 1, diagnosesUsed: task.diagnosesUsed + 1, recovery: { kind, reason, runId: run.id }, failureSummary: null });
  }

  private async finishDiagnosis(taskId: string, run: Run): Promise<void> {
    const task = this.requireTask(taskId);
    const recovery = task.recovery;
    if (!recovery || recovery.runId !== run.id) return;
    if (run.status === "stopped") {
      this.update(taskId, { recovery: null });
      this.stopByPerson(taskId, `A person stopped the diagnosis of: ${recovery.reason}`);
      return;
    }
    await this.host.removeRunWorktree(run.id);
    const diagnosisPath = join(this.taskDirectory(taskId), DIAGNOSIS_FILE);
    const report = (await this.readMasked(diagnosisPath)) ?? "";
    const diagnosis = (DIAGNOSIS_PATTERN.exec(report)?.[1]?.toLowerCase() ?? null) as FailureKind | null;
    const needed = NEEDED_PATTERN.exec(report)?.[1]?.trim() ?? "";
    const summary = summarizeDiagnosis(report);
    const plainSummary = SUMMARY_PATTERN.exec(report)?.[1]?.trim() ?? null;
    this.update(taskId, { diagnosisNote: summary || null, failureKind: diagnosis, failureSummary: plainSummary || null });
    const neededText = needed && !/^nothing\b/i.test(needed) ? needed : null;
    if (run.status === "succeeded" && this.isEnforcing(task) && task.devRunIds.length > 0 && diagnosis && !FIXABLE_DIAGNOSES.has(diagnosis)) {
      // A running task is not stopped for a person: a broken environment or a missing permission is
      // waited out and tried again, and a task whose own criteria are the problem goes out as a
      // draft that asks the person the question.
      this.update(taskId, { recovery: null });
      if (diagnosis === "environment" || diagnosis === "permission") {
        await this.waitAndRetry(taskId, diagnosis, `The diagnosis found ${diagnosis === "environment" ? "the environment" : "a missing permission"} is the cause: ${summary || recovery.reason}${neededText ? `\nNeeded: ${neededText}` : ""}\n(report: ${diagnosisPath})`, diagnosis, plainSummary || null);
        return;
      }
      if (diagnosis === "spec") {
        if (!neededText && ONLY_GATE_OUTPUT_PATTERN.test(report) && this.mayLetReviewDecide(this.requireTask(taskId), recovery.kind)) {
          this.update(taskId, { diagnosisNote: null, failureKind: null, failureSummary: null });
          await (task.fixRunIds.length > 0 ? this.continueFixRound(taskId) : this.continueDevelopment(taskId));
          return;
        }
        this.update(taskId, { specEscape: { at: this.host.now().toISOString(), reason: plainSummary || summary || recovery.reason } });
        if (neededText) this.update(taskId, { personTodos: mergePersonTodos(task.personTodos, [`[before-merge] Trả lời câu hỏi về yêu cầu của task: ${neededText}`]) });
        await this.finishAsDraft(taskId, "stalled", `the diagnosis found the task's own criteria are the problem, which no code change fixes: ${summary || recovery.reason}`);
        return;
      }
    }
    if (run.status !== "succeeded" || !diagnosis || !FIXABLE_DIAGNOSES.has(diagnosis)) {
      this.update(taskId, { recovery: null });
      const neededLine = needed && !/^nothing\b/i.test(needed) ? `\nNeeded: ${needed}` : "";
      this.stopForAutomaticFix(taskId, `${diagnosis ?? "undiagnosed"}: ${summary || recovery.reason}${neededLine}\n(report: ${diagnosisPath})`, diagnosis);
      return;
    }
    await this.startRecoveryRound(taskId, recovery, diagnosisPath);
  }

  // The goal check could not see evidence that Agent Fleet makes itself after the session. The verifier
  // sees it and tests every criterion, so it decides once before a person is asked.
  private mayLetReviewDecide(task: Task, kind: TaskRecovery["kind"]): boolean {
    return kind === "goal" && hasReviewStep(task) && task.ledger.length === 0 && this.ownCriteriaWithGates(task).length > 0;
  }

  private async startRecoveryRound(taskId: string, recovery: TaskRecovery, diagnosisPath: string): Promise<void> {
    const task = this.requireTask(taskId);
    const devStep = task.steps.find((step) => step.role === "dev");
    if (!devStep) throw new TaskError(`Task ${taskId} has no Develop step to recover with`);
    if (this.stopIfGoalTooLong(taskId)) {
      await this.host.persist();
      return;
    }
    if (!(await this.beginRound(taskId, task.devRunIds.map((runId) => this.host.requireRun(runId).projectId), task.devRunIds))) {
      await this.host.persist();
      return;
    }
    const round = this.requireTask(taskId).spent.rounds;
    const stepAgent = this.host.requireAgent(devStep.agentId);
    const directory = this.taskDirectory(taskId);
    const replacements = new Map<string, string>();
    for (const previousId of task.devRunIds) {
      const previous = this.host.requireRun(previousId);
      const project = this.host.requireProject(previous.projectId);
      const agent = this.host.devAgentFor(project.id) ?? stepAgent;
      const goal = this.goalFor(task, project);
      const instructions = [
        `You are the developer for agent-fleet task "${task.title}" in repository ${project.name}. Earlier attempts stopped: ${recovery.reason}`,
        `A diagnosis found the root cause and a new approach: ${diagnosisPath}. Follow its "Next approach"; do not repeat what already failed.`,
        "Your earlier work is already in this worktree; build on it rather than starting over. Resolve any conflict markers so both sides keep working.",
        this.describeFailedFleetRun(task),
        describeRerunCommands(task),
        describeFeatureWorktree(task),
        describeEarlierWork(task, this.tasks.get(task.stack?.taskId ?? "")?.title),
        describeDecisions(task),
        this.describeChecks(task, project.id),
        describeAgent(agent, this.host.sharedSkillsOf(project.id)),
        `Prove the change the way this repository's own rules say: if ${TASK_GUIDE_NAMES} exists in your working directory, read it first and follow its rules for acceptance criteria, proof and tests. Where it says nothing, write tests for the feature itself: tests that drive the behaviour this task is about through the code path the product really uses and check its result (for a journey question, ask that question and check the journey block or answer it produces), not tests of internal helpers or of unrelated code. ${this.describeSuiteRule(task, "Run those tests and the task's acceptance commands that are not gates; do not run the repository's whole suites, Agent Fleet runs its gates itself.")} Quote the summary line each command prints, not the full output. git is not available to you, so never claim anything that needs it, such as a diff, an unchanged file or a branch name. Write the tests from the task's acceptance criteria, one or more per criterion, each checking what that criterion promises (for a UI change, render the real component or page and assert what the user sees and can do); passing them is part of done. When a test fails, fix the code, not the test. Whether a test stays in the repository afterwards is up to the task or a repository rule you can quote; when neither says, delete the tests you wrote only to check your work once they pass. Make every check you add print what it proves, so a person can read it: for anything a user asks or sees, print the exact input and the output the feature gave (the question asked and the answer or block returned). Do not build fake services or simulated environments to make an integration or live check look passed. A real model that one of your allowed commands calls, such as an eval script, is reachable: when the task's result comes from a model, run that command and quote its summary lines; a threshold it misses is a failure to fix, not an environment problem.`,
        "The repository's .env is in place for the code to load; never read, print or copy it.",
        this.describeRounds(this.requireTask(taskId)),
        handoffInstruction(join(directory, HANDOFF_FILE), round),
        BLOCKED_AND_QUESTIONS_INSTRUCTION,
        "You run unattended: never ask questions. Do not try to run git; agent-fleet commits and gathers your work.",
      ].join("\n");
      const run = await this.startRun({
        taskId,
        role: "dev",
        projectId: project.id,
        agentId: agent.id,
        prompt: goal ? `/goal ${goal}` : instructions,
        instructions: goal ? `${instructions}\n${GOAL_VERDICT_INSTRUCTION}` : null,
        goalRounds: goal ? (task.goal?.rounds ?? DEFAULT_GOAL_ROUNDS) : null,
        reuseRunId: previousId,
        extraDirs: [directory],
        model: this.modelAfterDiagnosis(task, previous),
      });
      replacements.set(previousId, run.id);
    }
    const isAfterReview = recovery.kind === "review";
    this.update(taskId, {
      stage: "developing",
      devRunIds: task.devRunIds.map((runId) => replacements.get(runId) ?? runId),
      fixRunIds: isAfterReview ? [...replacements.values()] : [],
      reviewRound: isAfterReview ? 0 : task.reviewRound,
      recovery: { ...recovery, runId: null },
    });
  }

  private async continueFixRound(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (!task.fixRunIds.every((runId) => this.host.requireRun(runId).status === "succeeded")) return;
    this.update(taskId, { fixRunIds: [] });
    if (task.steps[task.stepIndex]?.role !== "review" && !task.steps.some((step, index) => index >= task.stepIndex && step.role === "review")) return;
    await this.startReview(taskId);
  }

  private async writeProof(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const lines = [`# Proof: ${task.title}`, "", `Workflow: ${task.workflowName} · risk: ${task.risk ?? "unknown"} · review rounds: ${task.reviewRound + 1}`, ""];
    lines.push("## Goal", "", task.goal ? task.goal.condition : "No explicit goal; the developers looped on the plan's acceptance criteria.", "");
    for (const runId of task.devRunIds) {
      const run = this.host.requireRun(runId);
      const project = this.host.requireProject(run.projectId);
      lines.push(`## ${project.name}`, "");
      lines.push(`- Goal: ${run.goalOutcome ?? "not checked"} (${run.goalFeedbackCount} failed check round(s))`);
      if (run.goalFeedback && run.goalOutcome !== "met") lines.push(`- Last check: ${run.goalFeedback}`);
      const evidence = await this.host.checkEvidenceOf(runId);
      if (evidence.length > 0) {
        lines.push("- Checks run in the last round:");
        for (const item of evidence) lines.push(`  - \`${item.command}\` → ${item.result.replace(/\s+/g, " ").trim() || "(no output)"}`);
      }
      lines.push("");
    }
    lines.push("## Review", "", `Verdict: ${task.reviewVerdict ?? "no review step"}${task.reviewPath ? ` · report: ${task.reviewPath}` : ""}`, "");
    await writeFile(join(this.taskDirectory(taskId), PROOF_FILE), `${lines.join("\n")}\n`, "utf8");
  }

  // Merged as Agent Fleet left it, or did a person add commits first? Agent Fleet's own later pushes
  // to the same branch (a fix to the pull request) count as Agent Fleet's.
  private async changedByPerson(landing: TaskLanding): Promise<boolean | null> {
    if (!landing.prUrl || !landing.agentHead) return null;
    const head = await this.host.pullRequestHead(landing.projectId, landing.prUrl).catch(() => null);
    if (!head) return null;
    const agentHeads = new Set(this.listTasks().flatMap((task) => task.landings).filter((other) => other.projectId === landing.projectId && other.branch === landing.branch).map((other) => other.agentHead));
    return !agentHeads.has(head);
  }

  async checkLandings({ isForced = false }: { isForced?: boolean } = {}): Promise<void> {
    const watched = this.listTasks().filter((candidate) => candidate.stage === "landing" || (candidate.stage === "done" && candidate.landings.some((landing) => landing.state === "open")));
    for (const task of watched) {
      const checked = new Map(await Promise.all(task.landings.map(async (landing) => [landing, await this.checkedLanding(landing, isForced)] as const)));
      const current = this.requireTask(task.id);
      const landings = current.landings.map((landing) => {
        const before = task.landings.find((candidate) => candidate.prUrl === landing.prUrl && candidate.projectId === landing.projectId);
        const after = before && checked.get(before);
        if (!before || !after || after === before) return landing;
        const isBodyWrittenMeanwhile = landing.pullRequest !== before.pullRequest;
        return isBodyWrittenMeanwhile ? { ...after, note: after.state === "open" ? landing.note : after.note, pullRequest: landing.pullRequest ?? null } : after;
      });
      if (landings.some((landing, index) => landing !== current.landings[index])) this.update(task.id, { landings });
      const closed = landings.find((landing) => landing.state === "closed");
      if (closed) this.stopByPerson(task.id, closedWithoutMergeReason(closed.prUrl));
      else if (current.stage === "landing" && !landings.some((landing) => landing.state === "open" && landing.autoMerge)) await this.finishLanding(task.id);
    }
    await this.host.persist();
  }

  private async checkedLanding(landing: TaskLanding, isForced: boolean): Promise<TaskLanding> {
    if (landing.state !== "open" || !landing.prUrl) return landing;
    const state = await this.host.pullRequestState(landing.projectId, landing.prUrl).catch((error: unknown) => {
      this.host.reportError(`Checking ${landing.prUrl} failed`, error);
      return "OPEN" as const;
    });
    if (state === "OPEN") return this.withPullRequestFacts(landing, landing.prUrl, isForced);
    const changedByPerson = state === "MERGED" ? await this.changedByPerson(landing) : null;
    return { ...landing, state: state === "MERGED" ? "merged" : "closed", note: null, settledAt: this.host.now().toISOString(), changedByPerson };
  }

  private async withPullRequestFacts(landing: TaskLanding, url: string, isForced: boolean): Promise<TaskLanding> {
    const age = landing.pullRequest ? this.host.now().getTime() - Date.parse(landing.pullRequest.checkedAt) : Number.POSITIVE_INFINITY;
    if (!isForced && age < PULL_REQUEST_FACTS_MAX_AGE_MS) return landing;
    try {
      const facts = await this.host.pullRequestFacts?.(landing.projectId, url);
      return facts ? { ...landing, note: noteForOpenSetup(landing.note, facts.setupTodos.length), pullRequest: { ...facts, checkedAt: this.host.now().toISOString() } } : landing;
    } catch (error) {
      this.host.reportError(`Reading the description and checks of ${url} failed`, error);
      return landing;
    }
  }

  applyPullRequestBody(url: string, body: string): boolean {
    const setupTodos = openSetupTodos(openBoxesOf(body), []);
    let hasChanged = false;
    for (const task of this.listTasks().filter((candidate) => candidate.landings.some((landing) => landing.prUrl === url))) {
      const landings = task.landings.map((landing) => (landing.prUrl === url ? withSetupTodos(landing, setupTodos) : landing));
      if (landings.every((landing, index) => landing === task.landings[index])) continue;
      this.update(task.id, { landings });
      hasChanged = true;
    }
    return hasChanged;
  }

  private async land(taskId: string): Promise<void> {
    const title = landingTitleOf(this.requireTask(taskId));
    const closedBase = await this.host.updateStack(taskId, title);
    if (closedBase) {
      await this.stopForClosedBase(taskId, closedBase.missingWork);
      return;
    }
    const task = this.requireTask(taskId);
    const parentBranch = task.fixesPullRequest?.branch ?? (task.parentId ? this.tasks.get(task.parentId)?.integrationBranch : null);
    const branch = task.integrationBranch ?? (parentBranch ? childBranchName(parentBranch, title, task.title, task.id) : branchNameFor(title, task.title, task.id));
    const homeBodyFile = join(this.taskDirectory(taskId), PR_BODY_FILE);
    const homeBody = await this.pullRequestBody(taskId, task.homeProjectId);
    await writeFile(homeBodyFile, homeBody, "utf8");
    const fixedPullRequest = task.landings.filter((landing) => landing.prUrl !== null && landing.prUrl === task.fixesPullRequest?.url);
    const landings: TaskLanding[] = [];
    for (const runId of task.devRunIds) {
      const run = this.host.requireRun(runId);
      if (!this.host.landsByPullRequest(run.projectId)) continue;
      const isHome = run.projectId === task.homeProjectId;
      const body = isHome ? homeBody : await this.pullRequestBody(taskId, run.projectId);
      const bodyFile = isHome ? homeBodyFile : join(this.taskDirectory(taskId), `pr-body-${run.projectId}.md`);
      if (!isHome) await writeFile(bodyFile, body, "utf8");
      const setupTodos = openSetupTodos(openBoxesOf(body), []);
      const outcome = await this.host.landRun(runId, { branch, title, bodyFile, isAutoMergeAllowed: mayMergeByItself(task) && setupTodos.length === 0, isDraft: task.stopKind !== null, openSetupCount: setupTodos.length });
      const at = this.host.now().toISOString();
      const pullRequest: LandingPullRequest | null = outcome.prUrl && outcome.state === "open" ? { setupTodos, isDraft: task.stopKind !== null, mergeable: "UNKNOWN", checks: "pending", failingChecks: [], checkedAt: at } : null;
      landings.push({ projectId: run.projectId, branch, ...outcome, openedAt: outcome.prUrl ? at : null, settledAt: outcome.state === "open" ? null : at, pullRequest });
    }
    this.update(taskId, { stage: "landing", landings: [...fixedPullRequest, ...landings] });
    await this.host.persist();
    const isWaitingForAutoMerge = landings.some((landing) => landing.state === "open" && landing.autoMerge);
    if (!isWaitingForAutoMerge) await this.finishLanding(taskId);
  }

  // A suspicious change of another repository has its box on the pull request of that repository: the
  // review of this one does not see that file.
  private isHeldByOtherPullRequest(todo: string, task: Task, projectId: string): boolean {
    const repository = readSuspectChange(todo)?.repository;
    if (!repository) return false;
    const others = task.devRunIds.map((runId) => this.host.requireRun(runId).projectId).filter((id) => id !== projectId && this.host.landsByPullRequest(id));
    return others.some((id) => this.host.requireProject(id).name === repository);
  }

  private async pullRequestBody(taskId: string, projectId: string): Promise<string> {
    const task = this.requireTask(taskId);
    const proof = (await readOptional(join(this.taskDirectory(taskId), PROOF_FILE))) ?? "";
    const referenced = new Set<number>();
    for (const match of `${task.title}\n${task.description}`.matchAll(ISSUE_REFERENCE_PATTERN)) referenced.add(Number(match[1] ?? match[2]));
    const links = [
      ...(task.source ? [`Closes #${task.source.number}`] : []),
      ...[...referenced].filter((issueNumber) => issueNumber !== task.source?.number).map((issueNumber) => `Refs #${issueNumber}`),
    ];
    const order = task.stack ? `Depends on ${task.stack.prUrl}. Merge that one first.\n\n` : "";
    const header = links.length > 0 ? `${order}${links.join("\n")}\n\n` : order;
    const children = this.listTasks().filter((candidate) => candidate.parentId === taskId);
    const childLines = children.map((child) => `- ${child.title} — ${child.landings.map((landing) => `\`${landing.branch}\` (${landing.state})`).join(", ") || "no changes"}`);
    const subTasks = children.length > 0 ? `## Sub-tasks merged into \`${task.integrationBranch}\`\n\n${childLines.join("\n")}\n\n` : "";
    const passed = task.passedSteps.length > 0 ? `## Opened before every step finished\n\n${task.passedSteps.map((line) => `- ${line}`).join("\n")}\n\n` : "";
    const verification = task.verification ? ((await readOptional(task.verification.path)) ?? "").replace(/^# Checks Agent Fleet ran itself\s*/, "") : "";
    const reviewProof = task.reviewPath ? acceptanceProofOf((await readOptional(task.reviewPath)) ?? "") : null;
    const acceptanceProof = reviewProof ? withoutLocalImages(reviewProof, `ảnh chụp xem trong Agent Fleet, task ${task.id.slice(0, 8)} → Tiêu chí hoàn thành`) : null;
    const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
    const criteriaSection = acceptanceProof
      ? `${PROOF_SECTION_HEADING}\n\nQC đã tự kiểm từng tiêu chí; đây là cái đã thử và cái thấy được.\n\n${acceptanceProof}\n\n`
      : criteria.length > 0
        ? `${PROOF_SECTION_HEADING}\n\nQC chưa ghi bằng chứng cho từng tiêu chí:\n\n${criteria.map((criterion) => `- ${criterion}`).join("\n")}\n\n`
        : "";
    const proofChecks = task.proofChecks ?? [];
    const strengthWords: Record<ProofCheck["strength"], string> = { rerun: "Agent Fleet chạy lại, pass", weak: "cần bạn kiểm", failed: "chạy lại fail" };
    const recheckSection = proofChecks.length > 0 ? `## Agent Fleet tự kiểm lại\n\nVới mỗi tiêu chí QC ghi Đạt, Agent Fleet chạy lại lệnh QC đưa ra. Tiêu chí "cần bạn kiểm" chỉ có ảnh hoặc mô tả, nên pull request này không tự merge.\n\n${proofChecks.map((check) => `- **${strengthWords[check.strength]}**: ${check.criterion}${check.command ? ` (\`${check.command}\`)` : ""}${check.files && check.files.length > 0 ? ` · bằng chứng: ${check.files.map((file) => `\`${basename(file)}\``).join(", ")} (xem trong Agent Fleet, task ${task.id.slice(0, 8)})` : ""}`).join("\n")}\n\n` : "";
    const manual = mergePersonTodos(task.personTodos.filter((todo) => !this.isHeldByOtherPullRequest(todo, task, projectId)), manualChecksOf(task.description));
    const userTest = task.reviewPath ? userTestOf((await readOptional(task.reviewPath)) ?? "") : null;
    const userTestSection = userTest ? `${USER_TEST_HEADING}\n\nCho người kiểm trên app sau khi deploy; không chặn merge.\n\n${userTest}\n\n` : "";
    const manualSection = [
      todoSection(PERSON_TODO_HEADING, "Việc agent không làm được trên máy này. PR Reviewer Worker không merge pull request này cho tới khi mọi ô được tích.", personTodosOfKind(manual, "before-merge"), "[ ] "),
      todoSection(AFTER_MERGE_HEADING, "Các việc này làm khi pull request đã merge; chúng không chặn merge.", personTodosOfKind(manual, "after-merge")),
      todoSection(NOTES_HEADING, "Chỉ để biết, không phải làm gì.", personTodosOfKind(manual, "note")),
    ].join("");
    const assumptions = task.questions.filter((question) => question.status !== "open");
    const assumed = assumptions.length > 0 ? `## Assumptions the developers made\n\nChoices made where the task said nothing. Only the ones listed as a box below wait for a person.\n\n${assumptions.map((question) => `- ${question.question} → ${question.status === "answered" ? `answered: ${question.answer ?? ""}` : `assumed: ${question.assumed}`} (${question.impact} impact)`).join("\n")}\n\n` : "";
    const decided = task.decisions.length > 0 ? `## Decisions taken while it ran\n\nCheck these before merging; each one changed what the task asked for.\n\n${task.decisions.map((decision) => `- By ${DECIDED_BY[decision.by]}: ${decision.reason ? `${decision.reason} — ` : ""}${decision.note}`).join("\n")}\n\n` : "";
    const ending = task.passedSteps.length > 0 ? "Opened by Agent Fleet before every step finished, as listed above; check it before merging." : "Opened by Agent Fleet after QC tested every criterion and passed it.";
    return fitPullRequestBody({
      required: this.host.maskSecrets(`${header}${criteriaSection}${recheckSection}${userTestSection}${subTasks}${passed}${decided}${assumed}${manualSection}`),
      checks: this.host.maskSecrets(verification.trim()),
      developer: this.host.maskSecrets(proof.trim()),
      ending: `---\n${ending}\n`,
    });
  }

  private async finishLanding(taskId: string): Promise<void> {
    this.update(taskId, { stage: "done" });
    for (const runId of this.requireTask(taskId).devRunIds) await this.host.removeRunWorktree(runId);
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
  }

  private async addDeveloperTodos(taskId: string): Promise<void> {
    const proof = await this.readMasked(join(this.taskDirectory(taskId), PROOF_DIRECTORY, PROOF_FILE));
    const added = proof ? personTodosOf(proof) : [];
    if (added.length > 0) this.update(taskId, { personTodos: mergePersonTodos(this.requireTask(taskId).personTodos, added) });
  }

  private async complete(taskId: string): Promise<void> {
    await this.addDeveloperTodos(taskId);
    await this.writeProof(taskId);
    const task = this.requireTask(taskId);
    const pullRequestRuns = task.devRunIds.filter((runId) => this.host.landsByPullRequest(this.host.requireRun(runId).projectId));
    if (pullRequestRuns.length > 0) {
      try {
        await this.land(taskId);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (error instanceof PullRequestRulesError) this.update(taskId, { stage: "failed", failureReason: `${error.message}\nThe code is finished and committed in the worktree. Fix the task's title or issue link, then press Resume to open the pull request.`, isRetryable: false, recovery: null, failureKind: "spec", needsPerson: null });
        else await this.recoverOrPark(taskId, "landing", `Landing failed: ${error.message}`);
        await this.host.persist();
      }
      for (const runId of task.devRunIds.filter((candidate) => !pullRequestRuns.includes(candidate))) {
        await this.host.gatherTaskRun(runId).catch((error: unknown) => this.host.reportError(`Gathering dev run ${runId} of task ${taskId} failed`, error));
      }
      return;
    }
    this.update(taskId, { stage: "done" });
    await this.host.persist();

    for (const runId of task.devRunIds) {
      await this.host.gatherTaskRun(runId).catch((error: unknown) => this.host.reportError(`Gathering dev run ${runId} of task ${taskId} failed`, error));
    }
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
  }

  private async removeHelperWorktrees(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const helperRunIds = task.reviewRunId ? [...task.planRunIds, task.reviewRunId] : task.planRunIds;
    for (const runId of helperRunIds) await this.host.removeRunWorktree(runId);
  }

  private async readMasked(path: string): Promise<string | null> {
    const content = await readOptional(path);
    return content === null ? null : this.host.maskSecrets(content);
  }

  private async readDocument(path: string | null): Promise<TaskDocument | null> {
    if (!path) return null;
    const content = await readOptional(path);
    return content === null ? null : { path, content: this.host.maskSecrets(content) };
  }

  private taskDirectory(taskId: string): string {
    return join(this.tasksRoot, taskId);
  }

  // A person's stop is not a failure, so it gets a fixed, true sentence instead of a model's
  // summary, which used to read like an error the owner had to investigate.
  private stopByPerson(taskId: string, reason: string): void {
    this.update(taskId, { stage: "failed", failureReason: reason, isRetryable: false, failureSummary: STOPPED_BY_PERSON_SUMMARY, isStoppedByPerson: true });
  }

  async rewriteStoppedGoal(taskId: string, condition: string): Promise<void> {
    const task = this.requireStage(taskId, "failed");
    if (!task.goal) throw new TaskError(`Task ${taskId} has no goal to rewrite`);
    this.update(taskId, { goal: { ...task.goal, condition: condition.trim() } });
    await this.host.persist();
  }

  async rewriteStoppedAcceptance(taskId: string, commands: readonly string[]): Promise<void> {
    this.requireStage(taskId, "failed");
    const acceptance = commands.map((command) => command.trim()).filter(Boolean);
    if (acceptance.length === 0 || acceptance.length > MAX_ACCEPTANCE_COMMANDS || acceptance.some((command) => command.length > MAX_ACCEPTANCE_COMMAND_LENGTH)) throw new TaskError("The replacement acceptance commands are empty, too many or too long");
    this.update(taskId, { acceptance, verification: null });
    await this.host.persist();
  }

  async addDecision(taskId: string, by: TaskDecision["by"], note: string, reason: string | null): Promise<void> {
    const task = this.requireStage(taskId, "failed");
    const trimmed = note.trim();
    if (!trimmed) throw new TaskError("Say what was decided");
    if (trimmed.length > MAX_DECISION_LENGTH) throw new TaskError(`A decision is limited to ${MAX_DECISION_LENGTH} characters`);
    const decisions = [...task.decisions, { by, note: trimmed, reason: reason?.trim() || null, at: this.host.now().toISOString() }];
    if (task.goal && fullGoal(task.goal.condition, decisions).length > GOAL_CONDITION_LIMIT) throw new TaskError(`With this decision the goal would pass the ${GOAL_CONDITION_LIMIT} characters /goal accepts; shorten the decision or the goal`);
    this.update(taskId, { decisions });
    await this.host.persist();
  }

  // Phase 3: a task finishes, or stops early with a report (docs/design/phase-3-finish-or-stop.md).

  private antiStuckOf(task: Task): AntiStuckSettings {
    return this.host.antiStuckOf(task.homeProjectId);
  }

  private isEnforcing(task: Task): boolean {
    return this.antiStuckOf(task).policy === "enforce";
  }

  private budgetOf(task: Task): TaskBudget {
    return task.budget ?? this.antiStuckOf(task).budget;
  }

  private async startRun(spec: TaskRunSpec): Promise<Run> {
    const spent = this.requireTask(spec.taskId).spent;
    this.update(spec.taskId, { spent: { ...spent, runs: spent.runs + 1 } });
    return this.host.startTaskRun(spec);
  }

  private addSpending(taskId: string, run: Run): void {
    if (this.spentRuns.has(run.id)) return;
    this.spentRuns.add(run.id);
    const spent = this.requireTask(taskId).spent;
    const activeMs = run.finishedAt ? activeMsOf(run, new Date(run.finishedAt)) : 0;
    this.update(taskId, { spent: { ...spent, costUsd: spent.costUsd + (run.totalCostUsd ?? 0), activeMs: spent.activeMs + activeMs } });
  }

  private overBudget(task: Task): string | null {
    const budget = this.budgetOf(task);
    const rounds = budget.rounds + task.spent.granted;
    if (task.spent.rounds >= rounds) return `it used ${task.spent.rounds} of its ${rounds} rounds`;
    if (task.spent.activeMs >= budget.hours * 3_600_000) return `its agents ran for ${(task.spent.activeMs / 3_600_000).toFixed(1)} of its ${budget.hours} hours`;
    if (budget.costUsd !== null && task.spent.costUsd >= budget.costUsd) return `it cost $${task.spent.costUsd.toFixed(2)} of its $${budget.costUsd}`;
    return null;
  }

  private retryTime(): string {
    return new Date(this.host.now().getTime() + RETRY_DELAY_MS).toISOString();
  }

  // The watchdog of a repository in shadow mode only writes down what it would have done.
  async noteWatchdog(taskId: string, line: string): Promise<void> {
    await this.noteShadow(taskId, line);
  }

  private async noteShadow(taskId: string, line: string): Promise<void> {
    await appendFile(join(this.taskDirectory(taskId), SHADOW_FILE), `- ${this.host.now().toISOString()} ${line}\n`, "utf8").catch((error: unknown) => this.host.reportError(`Could not write the shadow note of task ${taskId}`, error));
  }

  // Every round passes here first: the budget, the environment, a fresh install where dependencies
  // changed, then the facts of earlier rounds for the developer to read.
  private async beginRound(taskId: string, projectIds: readonly string[], previousRunIds: readonly string[]): Promise<boolean> {
    if (!this.requireTask(taskId).budget) this.update(taskId, { budget: this.antiStuckOf(this.requireTask(taskId)).budget });
    const task = this.requireTask(taskId);
    const isEnforcing = this.isEnforcing(task);
    const over = this.overBudget(task);
    if (over && isEnforcing) {
      await this.finishAsDraft(taskId, "budget", `The task stopped before another round because ${over}.`);
      return false;
    }
    if (over) await this.noteShadow(taskId, `would stop: budget (${over})`);
    for (const projectId of new Set(projectIds)) {
      const check = await this.host.checkEnvironment(projectId);
      if (check.ok) continue;
      const reason = `${this.host.requireProject(projectId).name} is not ready, so no developer was started: ${check.detail}`;
      if (isEnforcing) {
        await this.waitAndRetry(taskId, "environment", reason, "environment");
        return false;
      }
      await this.noteShadow(taskId, `would stop: ${reason}`);
    }
    const installNotes = await this.installWhereDependenciesChanged(taskId, previousRunIds);
    const spent = this.requireTask(taskId).spent;
    this.update(taskId, { spent: { ...spent, rounds: spent.rounds + 1 } });
    const started = this.requireTask(taskId);
    const allowed = this.budgetOf(started).rounds + started.spent.granted;
    const warning = started.spent.rounds >= Math.ceil(allowed * BUDGET_WARNING_SHARE) ? `This is round ${started.spent.rounds} of ${allowed}: the task stops when its budget runs out, so finish and prove what you can.` : null;
    const note = [started.roundNote, ...installNotes, warning].filter(Boolean).join("\n") || null;
    await this.writeRoundContext(taskId, note);
    this.update(taskId, { roundNote: null });
    return true;
  }

  private async installWhereDependenciesChanged(taskId: string, runIds: readonly string[]): Promise<string[]> {
    const task = this.requireTask(taskId);
    const command = this.antiStuckOf(task).installCommand;
    const last = task.ledger.at(-1);
    if (!command || !last) return [];
    const notes: string[] = [];
    for (const runId of runIds) {
      const run = this.host.requireRun(runId);
      const project = this.host.requireProject(run.projectId);
      if (this.requireTask(taskId).installedWorktrees.includes(run.worktreeName)) continue;
      if (!changesDependencies(last.files[project.name] ?? [])) continue;
      notes.push(await this.host.installInWorktree(runId, command).catch((error: unknown) => `Installing the dependencies of ${project.name} in its own worktree failed: ${error instanceof Error ? error.message : String(error)}`));
      this.update(taskId, { installedWorktrees: [...this.requireTask(taskId).installedWorktrees, run.worktreeName] });
    }
    return notes;
  }

  private async writeRoundContext(taskId: string, note: string | null): Promise<void> {
    const task = this.requireTask(taskId);
    const directory = this.taskDirectory(taskId);
    const handoff = (await readOptional(join(directory, HANDOFF_FILE))) ?? "";
    await writeFile(join(directory, ROUNDS_FILE), `${this.host.maskSecrets(renderRoundContext(task.ledger, handoff, note))}\n`, "utf8");
  }

  private describeRounds(task: Task): string {
    const lines: string[] = [];
    if (task.ledger.length > 0 || task.roundNote) lines.push(`What earlier rounds of this task did is in ${join(this.taskDirectory(task.id), ROUNDS_FILE)}. ${ROUNDS_GUIDE}`);
    const plan = this.describeProofPlan(task);
    if (plan) lines.push(plan);
    if (task.todayCheck) lines.push(`Before this task, Agent Fleet ran the acceptance commands on the target branch: ${task.todayCheck} A command that already passes there does not prove this change; prove each criterion with evidence of the new behaviour.`);
    return lines.join("\n");
  }

  private ladderOf(task: Task): { model: string | null } {
    return { model: task.ladderStep === 2 ? this.antiStuckOf(task).escalationModel : null };
  }

  // Work sent back twice for the same problem is not given to the same model a third time.
  private modelAfterDiagnosis(task: Task, previous: Run): string | null {
    if ((task.reviewReturns?.count ?? 0) < DIAGNOSE_AT_RETURN) return null;
    const used = (previous.modelUsed ?? previous.model ?? "").toLowerCase();
    return this.antiStuckOf(task).escalationModel ?? (used.includes(STRONGER_MODEL) ? null : STRONGER_MODEL);
  }

  // Resuming the developer's own session keeps its reasoning, but only while it makes progress: a
  // stuck session would keep its wrong idea, so those rounds start fresh from rounds.md.
  private resumableSession(task: Task, previous: Run): string | null {
    if (!this.antiStuckOf(task).resumeSessions || task.ladderStep !== 0 || !previous.sessionId || previous.watchdog) return null;
    return task.ledger.at(-1)?.judgement.startsWith("progress") ? previous.sessionId : null;
  }

  private async snapshotRound(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const snapshots: Record<string, string> = {};
    for (const runId of task.devRunIds) {
      const project = this.host.requireProject(this.host.requireRun(runId).projectId);
      const commit = await this.host.snapshotRun(runId, snapshotRef(taskId, task.spent.rounds, project.name), `Agent Fleet: task ${taskId.slice(0, 8)}, round ${task.spent.rounds}`).catch((error: unknown) => {
        this.host.reportError(`Could not snapshot ${project.name} for task ${taskId}`, error);
        return null;
      });
      if (commit) snapshots[project.name] = commit;
    }
    this.update(taskId, { pendingSnapshots: snapshots });
  }

  private async recordRound(taskId: string, review: string, verdict: ReviewVerdict | null, rerunFailed: ReadonlySet<string> = new Set()): Promise<ProgressJudgement> {
    const task = this.requireTask(taskId);
    const directory = this.taskDirectory(taskId);
    const diffHash: Record<string, string> = {};
    const files: Record<string, string[]> = {};
    for (const runId of task.devRunIds) {
      const project = this.host.requireProject(this.host.requireRun(runId).projectId);
      const diff = (await readOptional(join(directory, DIFF_DIRECTORY, `${project.name}.diff`))) ?? "";
      diffHash[project.name] = hashText(diff);
      files[project.name] = changedFilesOf(diff);
    }
    const isQcSkipped = review.includes(QC_SKIPPED_MARKER);
    const proofs = isQcSkipped ? [] : criterionProofsOf(acceptanceProofOf(review) ?? "");
    const handoff = (await readOptional(join(directory, HANDOFF_FILE))) ?? "";
    const verification = task.verification;
    const graded = this.gradeFleetRunCriteria(task);
    const withoutQc = (earlier: readonly string[] | undefined, isMet: boolean) => [...(earlier ?? []).filter((criterion) => !this.isFleetRun(task, criterion)), ...graded.filter((entry) => entry.isMet === isMet).map(({ criterion }) => criterion)];
    const entry: LedgerRound = {
      round: task.spent.rounds,
      at: this.host.now().toISOString(),
      diffHash,
      files,
      failures: verification && !verification.passed ? (verification.fingerprints && verification.fingerprints.length > 0 ? verification.fingerprints : verification.failures) : [],
      passing: verification?.passing ?? [],
      met: isQcSkipped ? withoutQc(task.ledger.at(-1)?.met, true) : proofs.filter((proof) => proof.result === "met" && !rerunFailed.has(proof.criterion)).map((proof) => proof.criterion),
      notMet: isQcSkipped ? withoutQc(task.ledger.at(-1)?.notMet, false) : proofs.filter((proof) => proof.result === "not-met" || rerunFailed.has(proof.criterion)).map((proof) => proof.criterion),
      verdict,
      snapshots: task.pendingSnapshots,
      hasHandoff: hasHandoffFor(handoff, task.spent.rounds),
      judgement: "",
      stuckRun: this.stuckRunOf(task),
      tried: await this.triedIn(task),
    };
    const earlier = task.ledger.at(-1)?.round === entry.round ? task.ledger.slice(0, -1) : task.ledger;
    const judgement = judgeProgress([...earlier, entry]);
    const judged = { ...entry, judgement: `${judgement.kind}${judgement.streak > 0 ? ` (${judgement.streak} round(s) without progress)` : ""}: ${judgement.reason}` };
    this.update(taskId, { ledger: [...earlier, judged], pendingSnapshots: {} });
    return judgement;
  }

  private async triedIn(task: Task): Promise<string[]> {
    const attempts: string[] = [];
    for (const runId of task.devRunIds) {
      const events = await this.host.runEventsOf(runId).catch(() => []);
      attempts.push(...triedFrom(events, `run ${runId.slice(0, 8)}`).map((attempt) => this.host.maskSecrets(attempt)));
    }
    return attempts;
  }

  private churnOf(task: Task, judgement: ProgressJudgement): string | null {
    const guessing = task.devRunIds.map((runId) => this.host.requireRun(runId).watchdog).find((trip) => trip && CHURN_KINDS.has(trip.kind));
    if (guessing) return guessing.detail;
    return judgement.reason.startsWith(RANDOM_WALK_REASON) ? judgement.reason : null;
  }

  private async restoreBeforeChurn(taskId: string, notes: string[]): Promise<void> {
    const task = this.requireTask(taskId);
    const last = task.ledger.at(-1);
    const before = bestRoundOf(task.ledger.slice(0, -1));
    if (!last || !before || before.met.length < last.met.length) return;
    for (const runId of task.devRunIds) {
      const project = this.host.requireProject(this.host.requireRun(runId).projectId);
      const commit = before.snapshots[project.name];
      if (commit) await this.host.restoreRun(runId, commit).catch((error: unknown) => this.host.reportError(`Could not restore ${project.name} to round ${before.round}`, error));
    }
    notes.push(`Agent Fleet put the code back to how it was after round ${before.round}, before the developer started changing code without getting closer. What round ${last.round} changed is kept in its snapshot (${Object.values(last.snapshots).join(", ") || "none"}) and its attempts are listed above.`);
  }

  // Commands Agent Fleet ran this round in the task's home repository, and that passed.
  private homeChecksPassed(task: Task): Set<string> {
    const prefix = checkName(this.host.requireProject(task.homeProjectId).name, "");
    return new Set((task.verification?.passing ?? []).filter((name) => name.startsWith(prefix)).map((name) => name.slice(prefix.length)));
  }

  // The verifier's word that a criterion works is checked: Agent Fleet runs the command it gave for
  // that criterion again itself. A command that passes is strong proof; one that fails means the
  // criterion is not met; no command, or one that cannot run here (a server, a key), leaves it to a
  // person to check on the pull request.
  private async checkProofs(taskId: string, review: string): Promise<ProofCheck[]> {
    const task = this.requireTask(taskId);
    const proofs = criterionProofsOf(acceptanceProofOf(review) ?? "").filter((proof) => proof.result === "met");
    if (proofs.length === 0) return [];
    const allowed = this.developerOf(task)?.commandAllowlist ?? [];
    // A command Agent Fleet already ran this round (a gate or an acceptance command) is not run again.
    const ranThisRound = this.homeChecksPassed(task);
    const carried = new Set((task.qcCarried ?? []).map(criterionKey));
    const manual = new Set(manualCriteriaOf(task).map(criterionKey));
    const fleetRun = new Map(this.fleetRunCriteriaOf(task).map((entry) => [criterionKey(entry.criterion), entry]));
    const earlier = new Map((task.proofChecks ?? []).map((check) => [criterionKey(check.criterion), check]));
    const runnable = [...new Set(proofs.filter((proof) => !carried.has(criterionKey(proof.criterion))).map((proof) => proof.command).filter((command): command is string => Boolean(command) && isCommandAllowed(command ?? "", allowed) && !ranThisRound.has(command ?? "")))];
    const results = new Map((await this.host.runInHomeWorktree(taskId, runnable).catch(() => [])).map((result) => [result.command, result]));
    for (const command of ranThisRound) if (!results.has(command)) results.set(command, { command, exitCode: 0, tail: "", isTimedOut: false });
    const requireFiles = this.antiStuckOf(task).requireProofFiles;
    const directory = this.taskDirectory(taskId);
    return proofs.map((proof): ProofCheck => {
      const key = criterionKey(proof.criterion);
      const byGates = fleetRun.get(key);
      if (byGates) return fleetRunProofCheck(byGates);
      const kept = carried.has(key) ? earlier.get(key) : undefined;
      if (kept) return kept;
      const command = proof.command ?? null;
      const files = existingProofFilesOf(proof, (file) => existsSync(join(directory, file)));
      // The person chose to check this one: no command an agent offers stands in for that.
      if (manual.has(key)) return { criterion: proof.criterion, strength: "weak", command, files, detail: MANUAL_DETAIL };
      if (requireFiles && files.length === 0) return { criterion: proof.criterion, strength: "failed", command, detail: "QC ghi Đạt nhưng không lưu tệp đầu ra nào cho tiêu chí này, nên chưa có bằng chứng" };
      if (!command) return { criterion: proof.criterion, strength: "weak", command: null, files, detail: "QC không ghi lệnh nào để chạy lại; bằng chứng chỉ là ảnh hoặc mô tả." };
      const result = results.get(command);
      if (!result) return { criterion: proof.criterion, strength: "weak", command, files, detail: "lệnh của QC nằm ngoài các lệnh developer được chạy, Agent Fleet không chạy lại." };
      if (hasNoTests(result) || passedWithoutTests(result)) return { criterion: proof.criterion, strength: "failed", command, files, detail: "lệnh không tìm thấy test nào để chạy, nên không chứng minh được gì" };
      if (!isFailure(result)) return { criterion: proof.criterion, strength: "rerun", command, files, detail: "Agent Fleet chạy lại và lệnh pass." };
      const kind = classifyCheckFailure(result);
      const tail = result.tail.trim().split(/\r?\n/).slice(-3).join(" / ").slice(0, 300);
      if (result.isTimedOut || kind !== "code") return { criterion: proof.criterion, strength: "weak", command, detail: `lệnh không chạy lại được ở đây (${result.isTimedOut ? "quá giờ" : kind}): ${tail}` };
      return { criterion: proof.criterion, strength: "failed", command, detail: `exit ${result.exitCode}: ${tail}` };
    });
  }

  private async suspectChangesIn(taskId: string): Promise<string[]> {
    const task = this.requireTask(taskId);
    const lines: string[] = [];
    for (const runId of task.devRunIds) {
      const project = this.host.requireProject(this.host.requireRun(runId).projectId);
      const diff = (await readOptional(join(this.taskDirectory(taskId), DIFF_DIRECTORY, `${project.name}.diff`))) ?? "";
      const measuring = project.id === task.homeProjectId ? task.acceptance.flatMap(filesNamedIn) : [];
      lines.push(...suspectChangesOf(diff, project.name, measuring));
    }
    return lines;
  }

  private stuckRunOf(task: Task): string | null {
    const lines = task.devRunIds.flatMap((runId) => {
      const run = this.host.requireRun(runId);
      return run.watchdog ? [`${this.host.requireProject(run.projectId).name}: ${run.watchdog.detail}`] : [];
    });
    return lines.length > 0 ? lines.join("; ") : null;
  }

  private longestFailing(task: Task): string | null {
    const counts = new Map<string, number>();
    for (const round of task.ledger) for (const criterion of round.notMet) counts.set(criterion, (counts.get(criterion) ?? 0) + 1);
    const current = task.ledger.at(-1)?.notMet ?? [];
    return current.sort((left, right) => (counts.get(right) ?? 0) - (counts.get(left) ?? 0))[0] ?? null;
  }

  // Returns whether another fix round should start.
  private async decideNextRound(taskId: string, judgement: ProgressJudgement): Promise<boolean> {
    const task = this.requireTask(taskId);
    const isEnforcing = this.isEnforcing(task);
    const notes: string[] = [];
    const stuck = task.ledger.at(-1)?.stuckRun;
    if (stuck) notes.push(`Agent Fleet ended the last developer run while it was still running, because it was stuck: ${stuck}. This round starts a new session: read ${ROUNDS_FILE} and do something different.`);
    const regressed = regressedChecks(task.ledger);
    const best = regressed.length > 0 ? bestRoundOf(task.ledger.slice(0, -1), regressed) : null;
    if (best && isEnforcing) {
      for (const runId of task.devRunIds) {
        const project = this.host.requireProject(this.host.requireRun(runId).projectId);
        const commit = best.snapshots[project.name];
        if (commit) await this.host.restoreRun(runId, commit).catch((error: unknown) => this.host.reportError(`Could not restore ${project.name} to round ${best.round}`, error));
      }
      notes.push(`Agent Fleet put the code back to how it was after round ${best.round}, because ${regressed.map((command) => `\`${command}\``).join(", ")} passed then and fails now. Build on that state.`);
    } else if (best) await this.noteShadow(taskId, `would restore round ${best.round}: ${regressed.join(", ")} passed then and fails now`);
    // A developer changing code without getting closer is guessing. More rounds of guessing only
    // spend the budget, so the code goes back to before the guessing and a diagnosis finds the
    // root cause before anyone changes more code.
    const churn = this.churnOf(task, judgement);
    if (churn && !isEnforcing) await this.noteShadow(taskId, `would diagnose first: ${churn}`);
    if (churn && isEnforcing && task.diagnosesUsed === 0 && task.devRunIds.length > 0) {
      if (!best) await this.restoreBeforeChurn(taskId, notes);
      this.update(taskId, { ladderStep: 0, roundNote: notes.join("\n") || null });
      await this.writeRoundContext(taskId, this.requireTask(taskId).roundNote);
      await this.recoverOrPark(taskId, "review", `The developer kept changing code without getting closer (${churn}). Find the root cause before anyone changes more code.`);
      return false;
    }
    if (judgement.kind === "progress" || !isEnforcing) {
      if (judgement.kind !== "progress") await this.noteShadow(taskId, `would act on ${judgement.kind}: ${judgement.reason}`);
      this.update(taskId, { ladderStep: 0, roundNote: notes.join("\n") || null });
      return true;
    }
    if (judgement.kind === "oscillating") {
      await this.stopOrDiagnose(taskId, "oscillating", judgement.reason);
      return false;
    }
    const model = this.antiStuckOf(task).escalationModel;
    if (judgement.streak === 1) {
      const focus = this.longestFailing(task);
      const failing = task.ledger.at(-1)?.failures[0];
      notes.push(focus ? `The last round made no progress (${judgement.reason}). This round, work only on this criterion: ${focus}. Keep every met criterion working and leave the others for later rounds.` : `The last round made no progress (${judgement.reason}). This round, fix only this failing check: ${failing ?? "the first failing check"}.`);
      this.update(taskId, { ladderStep: 1, roundNote: notes.join("\n") });
      return true;
    }
    if (judgement.streak === 2 && model && task.ladderStep < 2) {
      notes.push(`Two rounds made no progress (${judgement.reason}). This round runs on another model (${model}) with no memory of the earlier sessions: read ${ROUNDS_FILE} and take a different approach.`);
      this.update(taskId, { ladderStep: 2, roundNote: notes.join("\n") });
      return true;
    }
    await this.stopOrDiagnose(taskId, "stalled", judgement.reason);
    return false;
  }

  private async stopOrDiagnose(taskId: string, kind: Extract<StopKind, "stalled" | "oscillating">, reason: string): Promise<void> {
    const task = this.requireTask(taskId);
    this.update(taskId, { ladderStep: 0 });
    if (task.diagnosesUsed === 0 && task.devRunIds.length > 0) {
      await this.recoverOrPark(taskId, "review", `Rounds stopped buying progress (${kind}): ${reason}`);
      return;
    }
    await this.finishAsDraft(taskId, kind, `${reason}. A diagnosis already ran, so more rounds would look the same.`);
  }

  // While a task runs it is not stopped for a person: what is done is opened as a draft pull
  // request with what is left, so the person decides on the pull request. Work that cannot land as a
  // pull request of its own (local repositories, sub-tasks, pull request fixes) stops instead.
  private async finishAsDraft(taskId: string, kind: Extract<StopKind, "budget" | "stalled" | "oscillating">, reason: string, plainReason: string | null = null): Promise<void> {
    const task = this.requireTask(taskId);
    const canDraft = task.devRunIds.length > 0 && !task.parentId && !task.integrationBranch && !task.fixesPullRequest && task.devRunIds.every((runId) => this.host.landsByPullRequest(this.host.requireRun(runId).projectId));
    if (!canDraft) {
      await this.stopEarly(taskId, kind, reason, null, true, null, plainReason);
      return;
    }
    await this.stopEarly(taskId, kind, reason, null, false, null, plainReason);
    const budget = this.budgetOf(task);
    const plain = plainReason ?? plainStopLine(kind, this.requireTask(taskId), budget);
    const followUp = await this.splitRemaining(taskId);
    const rest = followUp ? ` Phần còn lại đã thành task ${followUp.id.slice(0, 8)} "${followUp.title}", đang giữ: Start nó sau khi merge pull request này.` : " Xem bảng tiêu chí ở trên; làm nốt hoặc đóng pull request này.";
    await this.landAsItIs(taskId, `Opened as a draft because ${reason}`, `[before-merge] Task chưa xong, mới làm một phần: ${plain}${rest}`);
  }

  // A task that met some criteria and is stuck on others ships what it met as a draft, and what is
  // left becomes a task of its own, held, carrying the diagnosis and what was tried, so the stuck
  // part neither holds back the rest nor is lost.
  private async splitRemaining(taskId: string): Promise<Task | null> {
    const task = this.requireTask(taskId);
    const last = task.ledger.at(-1);
    if (!last || last.met.length === 0 || last.notMet.length === 0 || task.parentId || task.integrationBranch) return null;
    const tried = [...new Set(task.ledger.flatMap((round) => round.tried ?? []))].slice(-8);
    const description = [
      `Phần còn lại của task "${task.title}" (${task.id.slice(0, 8)}). Phần đã làm được đã mở thành pull request nháp; merge nó trước rồi mới Start task này.`,
      "",
      "Done when:",
      ...last.notMet.map((criterion) => `- ${criterion}`),
      ...(tried.length > 0 ? ["", "Đã thử, không được (Agent Fleet ghi từ log của các lượt chạy):", ...tried.map((attempt) => `- ${attempt}`)] : []),
      ...(task.diagnosisNote ? ["", `Chẩn đoán gần nhất: ${task.diagnosisNote}`] : []),
    ].join("\n");
    try {
      return await this.createTask({
        title: `Làm nốt: ${task.title}`.slice(0, MAX_TITLE_LENGTH),
        description: this.host.maskSecrets(description).slice(0, MAX_DESCRIPTION_LENGTH),
        goal: null,
        acceptance: task.acceptance,
        mode: task.mode,
        priority: task.priority,
        risk: task.risk,
        dependsOn: [],
        targetBranch: task.targetBranch,
        parentId: null,
        integrationBranch: null,
        homeProjectId: task.homeProjectId,
        source: null,
        hold: true,
      });
    } catch (error) {
      this.host.reportError(`Could not split what is left of task ${taskId} into a task of its own`, error);
      return null;
    }
  }

  // summary: a plain summary a diagnosis wrote for the person; null lets the summarizing model write
  // one; left out, the summary says what Agent Fleet is waiting for.
  private async waitAndRetry(taskId: string, kind: Extract<StopKind, "blocked" | "environment" | "permission">, reason: string, failureKind: FailureKind, summary?: string | null): Promise<void> {
    const task = this.requireTask(taskId);
    const canWait = task.retryCount < WAIT_RETRIES;
    await this.stopEarly(taskId, kind, reason, failureKind, !canWait);
    if (!canWait) return;
    const waiting = `Agent Fleet tự thử lại sau 15 phút (lần ${task.retryCount + 1}/${WAIT_RETRIES}).`;
    this.update(taskId, {
      isRetryable: true,
      nextAttemptAt: this.retryTime(),
      failureReason: `${this.requireTask(taskId).failureReason ?? reason}\nTried again on its own every 15 minutes, up to ${WAIT_RETRIES} times (this is try ${task.retryCount + 1}).`,
      failureSummary: summary === undefined ? `Đang chờ: ${plainStopLine(kind, this.requireTask(taskId), this.budgetOf(task))} ${waiting}` : summary,
    });
  }

  // The handover gate: everything that would make a running task wait for a person is found here,
  // while the person who handed it over is still the one to fix it (docs/design/phase-3-finish-or-stop.md).
  private async checkReadyForHandover(taskId: string, verdict: ReadinessVerdict | null): Promise<void> {
    const task = this.requireTask(taskId);
    const settings = this.antiStuckOf(task);
    if (!settings.handoverGate || !this.isEnforcing(task)) return;
    const missing = findHandoverGaps(task, {
      ...this.handoverFactsOf(task.homeProjectId, this.developerOf(task)),
      uncovered: verdict?.uncovered ?? null,
      specProblems: verdict?.specProblems ?? [],
    });
    if (missing.length === 0) return;
    await this.stopEarly(taskId, "not-ready", `The task was not queued, because it could not run to its pull request without a person:\n${missing.map((gap) => `- ${gap.detail}`).join("\n")}`, null, true, rejectionOf(missing));
  }

  private developerOf(task: Task): AgentProfile | undefined {
    const devStep = task.steps.find((step) => step.role === "dev");
    return this.host.devAgentFor(task.homeProjectId) ?? (devStep ? this.host.requireAgent(devStep.agentId) : this.host.developerFor(task.homeProjectId));
  }

  // A dead service is found before any agent runs, while the person who handed the task over is
  // still the one to fix it.
  private async checkEnvironmentAtIntake(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const check = await this.host.checkEnvironment(task.homeProjectId);
    if (check.ok || !this.isEnforcing(task)) return;
    await this.stopEarly(taskId, "environment", `${this.host.requireProject(task.homeProjectId).name} is not ready, so the task was not queued: ${check.detail}`, "environment", true, { plain: servicesNotReadyText(this.host.requireProject(task.homeProjectId).name) });
  }

  private async stopEarly(taskId: string, kind: StopKind, reason: string, failureKind: FailureKind | null, needsPerson: boolean, intake: IntakeStop | null = null, plainReason: string | null = null): Promise<void> {
    const task = this.requireTask(taskId);
    const budget = this.budgetOf(task);
    const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
    const path = join(this.taskDirectory(taskId), STOP_FILE);
    await mkdir(this.taskDirectory(taskId), { recursive: true });
    await writeFile(path, this.host.maskSecrets(renderStopReport(task, kind, reason, budget, criteria, intake?.plain ?? plainReason ?? undefined)), "utf8");
    const gaps = intake?.gaps ?? [];
    const plain = intake?.plain ?? plainReason ?? plainStopLine(kind, task, budget);
    this.update(taskId, { handoverGaps: gaps.length > 0 ? [...gaps] : undefined, stage: "failed", checkRunId: null, isChecking: false, stopKind: kind, failureReason: `${reason}\nStop report: ${path}`, failureSummary: plain, failureKind, isRetryable: false, recovery: null, needsPerson: needsPerson ? plain : null, ladderStep: 0 });
  }

  private continueAfterEarlyStop(taskId: string): void {
    const task = this.requireTask(taskId);
    if (!task.stopKind) return;
    const at = this.host.now().toISOString();
    const patch: Partial<Task> = { stopKind: null, needsPerson: null, handoverGaps: undefined, ladderStep: 0, reviewReturns: null };
    // With the answer the work can go another way: a first round without progress is diagnosed again
    // instead of stopping the task before any developer has read the answer.
    if (task.stopKind === "stalled" || task.stopKind === "oscillating") Object.assign(patch, { diagnosesUsed: 0, codeReviewBlocks: 0 });
    if (task.stopKind === "budget") {
      const budget = this.budgetOf(task);
      patch.spent = { ...task.spent, granted: task.spent.granted + GRANTED_ROUNDS };
      patch.budget = { rounds: budget.rounds, hours: Math.max(budget.hours, task.spent.activeMs / 3_600_000 + budget.hours / 2), costUsd: budget.costUsd === null ? null : Math.max(budget.costUsd, task.spent.costUsd + budget.costUsd / 2) };
      patch.decisions = [...task.decisions, { by: "person", note: `Granted ${GRANTED_ROUNDS} more rounds after the task used its budget.`, reason: null, at }];
    }
    if (task.stopKind === "question") {
      const answer = [...task.decisions].reverse().find((decision) => decision.by === "person")?.note ?? null;
      patch.questions = task.questions.map((question): TaskQuestion => (question.status === "open" ? { ...question, status: "answered", answer } : question));
    }
    this.update(taskId, patch);
  }

  private async readDeveloperExit(taskId: string, run: Run): Promise<DeveloperExit> {
    const message = await this.host.finalMessageOf(run.id);
    this.recordQuestions(taskId, message);
    const blocked = readBlocked(message);
    if (!blocked) return "none";
    // Agent Fleet runs the gates itself in the review step, so not being allowed to run one never
    // holds the work up there. With no review step nobody else runs it, and it is a real block.
    if (blocked.kind === "permission" && hasReviewStep(this.requireTask(taskId)) && refusesOnlyGates(blocked.reason, this.host.gatesOf(run.projectId))) return "refused-gate";
    const project = this.host.requireProject(run.projectId);
    const reason = `The developer in ${project.name} reported the work cannot be done here: ${blocked.kind}: ${blocked.reason}`;
    if (!this.isEnforcing(this.requireTask(taskId))) {
      await this.noteShadow(taskId, `would stop: ${reason}`);
      return "none";
    }
    await this.waitAndRetry(taskId, "blocked", reason, blocked.kind);
    return "stopped";
  }

  private recordQuestions(taskId: string, message: string): void {
    const task = this.requireTask(taskId);
    const known = new Set(task.questions.map((question) => question.question.toLowerCase()));
    const raised = readQuestions(message).filter((question) => !known.has(question.question.toLowerCase()));
    if (raised.length === 0) return;
    const added = raised.map((question): TaskQuestion => ({ id: hashText(`${taskId}:${question.question}`), question: question.question, assumed: question.assumed, impact: question.impact, status: "assumed", answer: null, round: task.spent.rounds }));
    // A choice never stops the work. Reviews judge the ordinary ones; one about money, stored data
    // or permissions becomes a box the owner ticks before the merge.
    const questions = [...task.questions, ...added];
    this.update(taskId, { questions, personTodos: withOwnerConfirmation(task.personTodos, questions, this.awaitsCodeReview(task)) });
  }

  private async probeAcceptance(taskId: string, plan: readonly (string | null)[] | null): Promise<void> {
    const task = this.requireTask(taskId);
    const isProbing = this.antiStuckOf(task).probeAcceptance;
    // Only commands the developer may run are run here: planProofs refuses the others by name.
    const allowed = this.developerOf(task)?.commandAllowlist ?? [];
    const planned = commandsToProbe(this.criteriaFor(task), plan ?? [], allowed, this.gateListsAround(task.homeProjectId));
    if (!isProbing || (task.acceptance.length === 0 && planned.length === 0)) {
      if (plan) await this.judgeProofPlan(taskId, plan, isProbing ? [] : null);
      return;
    }
    let probeError: unknown = null;
    const probe = await this.host.probeAcceptance(taskId, planned).catch((error: unknown) => {
      this.host.reportError(`Could not prepare or run the acceptance commands of task ${taskId}`, error);
      probeError = error;
      return null;
    });
    if (!probe && this.isEnforcing(task) && this.antiStuckOf(task).handoverGate) {
      const detail = probeError instanceof Error ? probeError.message : String(probeError);
      await this.stopEarly(taskId, "probe", `Agent Fleet could not prepare the worktree to try the commands in: ${this.host.maskSecrets(detail)}`, "environment", true, { plain: probeFailureTextOf(probeError) });
      return;
    }
    if (plan && this.requireTask(taskId).stopKind === null) await this.judgeProofPlan(taskId, plan, probe?.results ?? []);
    if (!probe?.ran || this.requireTask(taskId).stopKind !== null) return;
    const path = join(this.taskDirectory(taskId), ACCEPTANCE_TODAY_FILE);
    await writeFile(path, `# The acceptance commands on ${task.fixesPullRequest ? "the pull request's branch" : "the target branch"}, before the task\n\n${this.host.maskSecrets(probe.report)}\n`, "utf8");
    if (probe.cannotRun && this.isEnforcing(task)) {
      await this.stopEarly(taskId, "probe", `${probe.cannotRun} Output: ${path}`, "environment", true, { plain: COMMAND_CANNOT_RUN_TEXT });
      return;
    }
    if (probe.alreadyPasses.length > 0) this.update(taskId, { todayCheck: `${probe.alreadyPasses.map((command) => `\`${command}\``).join(", ")} already passed there (${path}).` });
  }

  // How each criterion will be proven is settled at intake, while the person is there: a criterion
  // with no command to check it, or one that already passes or cannot run on the target branch, is a
  // problem with the task, and the task waits for its author.
  private async judgeProofPlan(taskId: string, plan: readonly (string | null)[], probed: readonly ProbedCommand[] | null): Promise<void> {
    const task = this.requireTask(taskId);
    const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
    if (criteria.length === 0) return;
    const { proofPlan, problems } = planProofs(criteria, plan, probed, this.developerOf(task)?.commandAllowlist ?? [], task.fixesPullRequest ? PULL_REQUEST_BRANCH : TARGET_BRANCH, this.gateListsAround(task.homeProjectId));
    this.update(taskId, { proofPlan });
    if (!this.antiStuckOf(task).handoverGate || !this.isEnforcing(task) || problems.length === 0) return;
    await this.stopEarly(taskId, "not-ready", `The task was not queued, because some criteria cannot be proven by Agent Fleet:\n${problems.map((line) => `- ${line}`).join("\n")}`, "spec", true, rejectionOf(findProofPlanGaps(proofPlan)));
  }

  private describeProofPlan(task: Task): string {
    const plan = (task.proofPlan ?? []).filter((proof) => proof.command && (proof.status === "fails" || proof.status === "unwritten") && !this.isFleetRun(task, proof.criterion));
    if (plan.length === 0) return "";
    return `At intake, Agent Fleet planned one command to prove each of these criteria, and ran it on the target branch, where it fails as it should before the change. Make each pass by making the criterion work (write the test it runs if it does not exist yet, testing the real behaviour); QC gives these as its Lệnh unless it finds a better check:\n${plan.map((proof) => `- ${proof.criterion}: \`${proof.command}\``).join("\n")}`;
  }

  // Two tasks may change the same contract or migration in separate worktrees; the later one waits
  // for the earlier to land instead of meeting it in a conflict (5.13).
  private async waitForClaimHolder(taskId: string): Promise<boolean> {
    const task = this.requireTask(taskId);
    const last = task.ledger.at(-1);
    if (!last) return false;
    const exclusive = this.antiStuckOf(task).exclusivePaths;
    const claims = [...new Set([...task.claims, ...Object.entries(last.files).flatMap(([repository, files]) => matchingPaths(files, exclusive).map((path) => `${repository}:${path}`))])];
    if (claims.length !== task.claims.length) this.update(taskId, { claims });
    if (claims.length === 0) return false;
    const firstAt = (candidate: Task) => candidate.ledger[0]?.at ?? candidate.updatedAt;
    const holder = this.listTasks().find((other) => other.id !== taskId && ACTIVE_STAGES.has(other.stage) && other.claims.some((claim) => claims.includes(claim)) && firstAt(other) < firstAt(task) && !other.dependsOn.includes(taskId));
    if (!holder || task.dependsOn.includes(holder.id)) return false;
    const shared = holder.claims.filter((claim) => claims.includes(claim));
    if (!this.isEnforcing(task)) {
      await this.noteShadow(taskId, `would wait for ${holder.id.slice(0, 8)}: both change ${shared.join(", ")}`);
      return false;
    }
    this.update(taskId, { dependsOn: [...task.dependsOn, holder.id], stage: task.isHeld ? "on-hold" : "backlog", isChecked: true, readinessNote: `Chờ task "${holder.title}" xong rồi mới chạy tiếp, vì cả hai cùng sửa ${shared.join(", ")}.` });
    return true;
  }

  private stopIfGoalTooLong(taskId: string): boolean {
    const task = this.requireTask(taskId);
    const goal = this.goalFor(task, this.host.requireProject(task.homeProjectId));
    if (!goal) return false;
    const length = goal.length;
    if (length <= GOAL_CONDITION_LIMIT) return false;
    this.stopForAutomaticFix(taskId, `The goal is too long for /goal: ${length} characters with agent-fleet's evidence rules and the decisions, and /goal accepts at most ${GOAL_CONDITION_LIMIT}. Shorten the goal by at least ${length - GOAL_CONDITION_LIMIT} characters, keeping every criterion and threshold.`, "spec");
    return true;
  }

  // A task that fixes a pull request (conflicts, CI, a reopen) has nothing left to do once that
  // pull request is merged or closed; it is closed with that reason instead of being retried,
  // rescued or handed to a person.
  fixTasksToCheck(): Task[] {
    return this.listTasks().filter((task) => task.fixesPullRequest?.url && !task.archivedAt && task.stage !== "done" && task.stage !== "rejected" && task.stage !== "not-needed");
  }

  async closeAsObsolete(taskId: string, reason: string, url: string, state: Exclude<PullRequestState, "OPEN">): Promise<void> {
    const task = this.requireTask(taskId);
    const closure: TaskClosure = { kind: state === "MERGED" ? "pull-request-merged" : "pull-request-closed", closedBy: "agent-fleet", reference: { kind: "pull-request", url }, at: this.host.now().toISOString() };
    this.update(taskId, { ...SETTLED_PROGRESS, stage: "not-needed", closure, failureReason: reason, failureSummary: reason });
    for (const runId of task.devRunIds) await this.host.removeRunWorktree(runId);
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
  }

  // A stopped fix task has nothing left to do once a newer task works on the same pull request. Its
  // worktree stays: the newer task may not have taken over what was unfinished there.
  async closeReplacedFixTasks(): Promise<Task[]> {
    const live = this.listTasks().filter((task) => task.fixesPullRequest?.url && !task.archivedAt && task.stage !== "rejected" && task.stage !== "not-needed");
    const isReplaced = (task: Task): boolean => live.some((newer) => newer.fixesPullRequest?.url === task.fixesPullRequest?.url && newer.createdAt > task.createdAt);
    const openedIt = (task: Task): boolean => task.landings.some((landing) => landing.prUrl === task.fixesPullRequest?.url);
    const replaced = live.filter((task) => task.stage === "failed" && !task.isRetryable && !task.isStoppedByPerson && !openedIt(task) && isReplaced(task));
    if (replaced.length === 0) return [];
    for (const task of replaced) {
      const url = task.fixesPullRequest?.url ?? "";
      const closure: TaskClosure = { kind: "replaced", closedBy: "agent-fleet", reference: { kind: "pull-request", url }, at: this.host.now().toISOString() };
      this.update(task.id, { ...SETTLED_PROGRESS, stage: "not-needed", closure, failureReason: null, failureSummary: null });
      await this.removeHelperWorktrees(task.id);
    }
    await this.host.persist();
    return replaced;
  }

  async stopForClosedPullRequest(taskId: string, url: string): Promise<void> {
    this.stopByPerson(taskId, closedWithoutMergeReason(url));
    await this.host.persist();
  }

  assertCanCloseDoneElsewhere(taskId: string, reference: TaskClosureReference): void {
    const task = this.requireTask(taskId);
    if (!canMarkDoneElsewhere(task.stage) && !correctsDoneElsewhere(task, reference)) throw new TaskError(`Task "${task.title}" is ${task.stage}; only a task that is On hold, Queued, waiting for a person, Stopped or Rejected can be marked done elsewhere`);
    if (this.isCheckRunning(task)) throw new TaskError(`Task "${task.title}" is being checked by the supervisor; wait for the check to end, or stop it first`);
    const unfinished = this.listTasks().filter((candidate) => candidate.parentId === taskId && !isDoneForDependents(candidate));
    if (unfinished.length > 0) throw new TaskError(`Task "${task.title}" still has unfinished sub-tasks: ${this.titlesOf(unfinished.map((child) => child.id))}`);
  }

  async closeDoneElsewhere(taskId: string, closure: Pick<TaskClosure, "closedBy" | "reference">): Promise<Task> {
    this.assertCanCloseDoneElsewhere(taskId, closure.reference);
    this.update(taskId, { ...SETTLED_PROGRESS, stage: "not-needed", closure: { ...closure, kind: "done-elsewhere", at: this.host.now().toISOString() }, failureReason: null, failureSummary: null, isHeld: false });
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
    return this.requireTask(taskId);
  }

  // A refused fix task that will not be written again: its pull request says why, on its own card.
  async closeRefusedFixTask(taskId: string, reason: string): Promise<void> {
    const task = this.requireStage(taskId, "failed");
    if (task.stopKind !== "not-ready" || !task.fixesPullRequest) throw new TaskError(`Task ${taskId} is not a refused fix task`);
    this.update(taskId, { ...SETTLED_PROGRESS, handoverGaps: undefined, stage: "rejected", failureReason: reason, failureSummary: reason });
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
  }

  async addPersonTodo(taskId: string, todo: string): Promise<void> {
    const task = this.requireTask(taskId);
    this.update(taskId, { personTodos: mergePersonTodos(task.personTodos, [todo]) });
    await this.host.persist();
  }

  private stopForAutomaticFix(taskId: string, reason: string, kind: FailureKind | null = null): void {
    const retryCount = this.requireTask(taskId).retryCount;
    const isPersonOnly = kind !== null && PERSON_ONLY_KINDS.has(kind);
    const retryLimit = isPersonOnly ? PERSON_ONLY_RETRIES : MAX_AUTOMATIC_RETRIES;
    const canRetry = retryCount < retryLimit;
    const ending = canRetry
      ? isPersonOnly
        ? "\nRetried once more in 15 minutes in case the diagnosis was wrong."
        : ""
      : `\nStopped after ${retryLimit} automatic ${retryLimit === 1 ? "retry" : "retries"}; the Task Rescue Worker decides what happens next.`;
    this.update(taskId, { stage: "failed", checkRunId: null, failureReason: `${reason}${ending}`, isRetryable: canRetry, recovery: null, failureKind: kind, needsPerson: null, nextAttemptAt: canRetry ? this.retryTime() : null });
  }

  private async resumeCurrentStep(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const cutOffRunIds = task.interruption?.runIds.filter((runId) => this.host.requireRun(runId).status === "interrupted") ?? [];
    if (cutOffRunIds.length > 0) {
      await this.continueInterruptedRuns(taskId, cutOffRunIds);
      return;
    }
    if (wasRoundCutOff(task)) this.takeBackInterruptedRound(taskId);
    this.update(taskId, { interruption: null });
    if (task.recovery) {
      await this.restartRecovery(taskId, task.recovery);
      return;
    }
    if (task.fixRunIds.length > 0) {
      await this.restartFixRound(taskId);
      return;
    }
    const step = task.steps[task.stepIndex];
    if (!step) {
      await this.complete(taskId);
      return;
    }
    if (step.role === "plan") await this.startPlanning(taskId);
    if (step.role === "dev") {
      this.update(taskId, { stage: "developing" });
      await this.startDevStep(taskId);
    }
    if (step.role === "review") await this.startReview(taskId);
  }

  private async restartRecovery(taskId: string, recovery: TaskRecovery): Promise<void> {
    if (recovery.runId === null) {
      await this.startRecoveryRound(taskId, recovery, join(this.taskDirectory(taskId), DIAGNOSIS_FILE));
      return;
    }
    // The interrupted diagnosis never wrote its verdict, so it must not use up one of the task's diagnoses.
    this.update(taskId, { diagnosisCount: Math.max(0, this.requireTask(taskId).diagnosisCount - 1) });
    await this.recoverOrPark(taskId, recovery.kind, recovery.reason);
  }

  private async restartFixRound(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    this.update(taskId, { reviewRound: Math.max(0, task.reviewRound - 1) });
    await this.startFixRound(taskId, task.reviewPath ?? join(this.taskDirectory(taskId), REVIEW_FILE));
  }

  private park(taskId: string, reason: string): void {
    this.update(taskId, { ...FRESH_PROGRESS, stage: "on-hold", isHeld: true, readinessNote: reason });
    this.holdQueuedDependents(taskId);
  }

  private holdQueuedDependents(taskId: string): void {
    const dependents = this.listTasks().filter((task) => !task.integrationBranch && task.dependsOn.includes(taskId) && (task.stage === "backlog" || task.stage === "checking") && !task.isHeld);
    for (const dependent of dependents) {
      this.update(dependent.id, dependent.stage === "backlog" ? { stage: "on-hold", isHeld: true } : { isHeld: true });
      this.holdQueuedDependents(dependent.id);
    }
  }

  private waitForUsageLimit(taskId: string, run: Run): void {
    const task = this.requireTask(taskId);
    const restingStage = task.isHeld ? "on-hold" : "backlog";
    if (run.role === "supervise") {
      this.update(taskId, { stage: restingStage, checkRunId: null, isChecked: false });
      return;
    }
    this.requeueAtCurrentStep(taskId);
  }

  private requeueAtCurrentStep(taskId: string): void {
    this.update(taskId, { stage: this.requireTask(taskId).isHeld ? "on-hold" : "backlog", isChecked: true });
  }

  private failRetryably(taskId: string, reason: string): void {
    this.update(taskId, { failureSummary: null });
    this.stopForAutomaticFix(taskId, reason);
  }

  async retryFailedTasks(): Promise<SweepTaskNote[]> {
    const retried = this.listTasks()
      .filter((task) => task.isRetryable && task.retryCount < (task.stopKind && WAIT_KINDS.has(task.stopKind) ? WAIT_RETRIES : MAX_AUTOMATIC_RETRIES) && task.stage === "failed")
      .filter((task) => this.host.now().getTime() >= (task.nextAttemptAt ? Date.parse(task.nextAttemptAt) : Date.parse(task.updatedAt) + RETRY_DELAY_MS))
      .map((task) => {
        const attempt = task.retryCount + 1;
        const restingStage = task.isHeld ? "on-hold" : "backlog";
        if (task.steps.length > 0) this.update(task.id, { stage: restingStage, retryCount: attempt, isChecked: true, failureReason: null, failureSummary: null, isRetryable: false, diagnosisCount: 0, recovery: null, failureKind: null, needsPerson: null, stopKind: null, nextAttemptAt: null });
        else this.update(task.id, { ...FRESH_PROGRESS, stage: restingStage, retryCount: attempt, nextAttemptAt: null });
        return { taskId: task.id, title: task.title, note: `Retry ${attempt} of ${MAX_AUTOMATIC_RETRIES} after: ${task.failureReason ?? task.readinessNote ?? "a transient failure"}` };
      });
    if (retried.length > 0) await this.host.persist();
    return retried;
  }

  private update(taskId: string, patch: Partial<Task>): Task {
    const current = this.requireTask(taskId);
    const isDescriptionChanged = patch.description !== undefined && patch.description !== current.description;
    const changed: Task = { ...current, ...patch, ...(isDescriptionChanged ? { descriptionSummary: null } : {}), updatedAt: this.host.now().toISOString() };
    const merged: Task = changed.interruption && !WAITING_TO_CONTINUE_STAGES.has(changed.stage) ? { ...changed, interruption: null } : changed;
    const next: Task = canGiveUpRescueOf(merged) ? merged : { ...merged, ...NO_RESCUE_GIVE_UP };
    this.tasks.set(taskId, next);
    this.host.notifyTask(next);
    const isContinuing = AGENT_STAGES.has(next.stage);
    if (!current.interruption || next.interruption || isContinuing) return next;
    this.settleInterruption(current, current.interruption.runIds);
    return this.requireTask(taskId);
  }

  private requireTask(taskId: string): Task {
    const task = this.tasks.get(taskId);
    if (!task) throw new TaskError(`Task ${taskId} does not exist`);
    return task;
  }

  private requireStage(taskId: string, stage: Task["stage"]): Task {
    const task = this.requireTask(taskId);
    if (task.stage !== stage) throw new TaskError(`Task ${taskId} is ${task.stage}, not ${stage}`);
    return task;
  }
}
