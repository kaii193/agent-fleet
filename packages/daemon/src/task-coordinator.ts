import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentProfile, FailureKind, Project, ReviewVerdict, Run, RunRole, StepRole, SweepTaskNote, Task, TaskDecision, TaskDocument, TaskDocuments, TaskGoal, TaskLanding, TaskMode, TaskPriority, TaskRecovery, TaskRisk, TaskSource, Workflow, WorkflowStep } from "@agent-fleet/shared";
import { z } from "zod";
import { GOAL_VERDICT_INSTRUCTION } from "./goal-verdict.ts";
import { readReadinessVerdict } from "./task-scheduler.ts";
import { branchNameFor, childBranchName, fallbackCommitTitle, type PullRequestState } from "./task-landing.ts";
import type { FailureToSummarize } from "./plain-summary.ts";
import { ANY_COMMAND, describeAnyCommand } from "./command-rules.ts";
import { contradictedCommands, fullGoal, GOAL_CONDITION_LIMIT, keepsEveryThreshold, MAX_DECISION_LENGTH, maxGoalLength, unacceptedScripts, unprovableEvidenceIn } from "./goal-text.ts";
import { describeResult, type CheckResult } from "./check-compare.ts";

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
}

export interface LandingRequest {
  branch: string;
  title: string;
  bodyFile: string;
  isAutoMergeAllowed: boolean;
}

export interface LandingOutcome {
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
  targetBranch: string | null;
  parentId: string | null;
  integrationBranch: string | null;
}

export interface NewTask extends TaskDraft {
  homeProjectId: string;
  source: TaskSource | null;
  hold: boolean;
  fixesPullRequest?: { url: string; branch: string; mergeBase?: string | null } | null;
}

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
  landRun(runId: string, request: LandingRequest): Promise<LandingOutcome>;
  pullRequestState(projectId: string, prUrl: string): Promise<PullRequestState>;
  devAgentFor(projectId: string): AgentProfile | undefined;
  sharedSkillsOf(projectId: string): string[];
  workspaceProjectsOf(projectId: string): Project[];
  startTaskRun(spec: TaskRunSpec): Promise<Run>;
  requireRun(runId: string): Run;
  gatherTaskRun(runId: string): Promise<void>;
  removeRunWorktree(runId: string): Promise<void>;
  computeRunDiff(runId: string): Promise<string>;
  compareChecks(taskId: string): Promise<string>;
  verify(taskId: string): Promise<VerificationOutcome>;
  acceptanceAtBase(runId: string, commands: readonly string[]): Promise<CheckResult[] | null>;
  developerLogOf(taskId: string): Promise<string>;
  gatesOf(projectId: string): string[];
  prepareConflictResolution(taskId: string): Promise<string[]>;
  persist(): Promise<void>;
  notifyTask(task: Task): void;
  reportError(message: string, error: unknown): void;
  summarizePlainly(failure: FailureToSummarize): Promise<string | null>;
  now(): Date;
  createId(): string;
}

export interface VerificationOutcome {
  ran: boolean;
  passed: boolean;
  report: string;
  failures: string[];
}

const MAX_TITLE_LENGTH = 200;
const MAX_ACCEPTANCE_COMMANDS = 10;
const MAX_ACCEPTANCE_COMMAND_LENGTH = 500;
const MAX_NO_PROGRESS_ROUNDS = 3;
const VERIFICATION_FILE = "verification.md";
const BASELINE_FILE = "acceptance-at-base.md";
const DEVELOPER_LOG_FILE = "developer-log.md";
const CHECK_TIME_LIMIT = "15 minutes";
const PLAN_DECISIONS_PATTERN = /^##\s*Decisions\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im;
const PLAN_ACCEPTANCE_PATTERN = /^##\s*Acceptance commands\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im;
const PLAN_NEEDS_PERSON_PATTERN = /^##\s*Needs a person\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/im;
const NONE_ITEM_PATTERN = /^(?:none|không có|n\/a)\b/i;
const CRITERIA_HEADING_PATTERN = /^\s*(?:#+\s*)?\**\s*(?:done when|xong khi|acceptance criteria)\s*:?\s*\**\s*$/i;
const CRITERION_ITEM_PATTERN = /^\s*[-*]\s+(?:\[[ xX]\]\s+)?(.+)$/;
const ACCEPTANCE_PROOF_PATTERN = /^##\s*Acceptance criteria\s*$([\s\S]*?)(?=^##\s|^Summary:|^\**Verdict:|(?![\s\S]))/im;
const UNPROVEN_ITEM_PATTERN = /^\s*[-*]\s+\[\s\]\s+(.+)$/;
const PROOF_ITEM_PATTERN = /^\s*[-*]\s+\[(?:\s|x|X|manual)\]\s+/;
export const BASELINE_NOTE_PREFIX = "The acceptance commands cannot prove this task yet:";
const ADDED_COMMAND_PATTERN = /^`([^`]+)`/;
export const TASK_GUIDE_PATH = ".claude/skills/gf-fleet-task/SKILL.md";
const ADDED_CHECKS_PATTERN = /^##\s*Added checks\s*$([\s\S]*?)(?=^##\s|^Summary:|^\**Verdict:|(?![\s\S]))/im;
const MANUAL_CHECKS_HEADING = /^(?:#+\s*)?(?:\**)?(?:manual checks[^\n]*|kiểm tay[^\n]*)$/im;
const MAX_DESCRIPTION_LENGTH = 20_000;
const PLAN_FILE = "plan.md";
const ORDER_FILE = "order.json";
const REVIEW_FILE = "review.md";
const PROOF_FILE = "proof.md";
const PR_BODY_FILE = "pr-body.md";
const SUB_TASK_WORKFLOW_RISK: TaskRisk = "medium";
const BRANCH_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PARENT_OPEN_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "checking"]);
const ISSUE_REFERENCE_PATTERN = /(?:^|[^\w&])#(\d+)\b|github\.com\/[\w.-]+\/[\w.-]+\/issues\/(\d+)/g;
const DIFF_DIRECTORY = "diffs";
const DIAGNOSIS_FILE = "diagnosis.md";
const CHECK_EVIDENCE_FILE = "check-evidence.md";
const MAX_DIAGNOSES = 2;
const DIAGNOSIS_SUMMARY_LENGTH = 400;
const DIAGNOSIS_PATTERN = /^\s*\**Diagnosis:\s*(code|conflict|environment|permission|spec)\b/im;
const NEEDED_PATTERN = /^\s*\**Needed:\**\s*(.+)$/im;
const SUMMARY_PATTERN = /^\s*\**Summary:\**\s*(.+)$/im;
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
const DEFAULT_GOAL_ROUNDS = 4;
const MAX_AUTOMATIC_RETRIES = 3;
const RETRY_DELAY_MS = 15 * 60 * 1000;
const PERSON_ONLY_RETRIES = 1;
const FRESH_PROGRESS = {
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
} satisfies Partial<Task>;
const DEFAULT_RISK: TaskRisk = "medium";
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
  if (agent.instructions) lines.push(`Instructions for you as ${agent.name}:\n${agent.instructions}`);
  return lines.join("\n");
}

const DECIDED_BY: Record<TaskDecision["by"], string> = { person: "the task's owner", "rescue-worker": "the Task Rescue Worker", evaluator: "the reviewer", planner: "the planner" };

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
      if (item && !lines.includes(item)) lines.push(item);
    }
  }
  return lines;
}

function describeDecisions(task: Task): string {
  if (task.decisions.length === 0) return "";
  const lines = task.decisions.map((decision) => `- by ${DECIDED_BY[decision.by]}: ${decision.note}`);
  return `Decisions taken after this task stopped. Follow them; where they contradict the task or the goal, the decision wins:\n${lines.join("\n")}`;
}

function describeConflictMerge(task: Task): string {
  const base = task.fixesPullRequest?.mergeBase;
  if (!base) return "";
  return `Before you started, agent-fleet merged origin/${base} into this worktree to bring the pull request up to date, and the merge left conflict markers (<<<<<<<, =======, >>>>>>>). Find every file that still has them with the Grep tool, resolve each conflict so both sides keep working, and leave no marker behind. Do not drop the other side's changes.`;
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
    .filter((line) => line.length > 0 && !line.startsWith("#") && !DIAGNOSIS_PATTERN.test(line) && !NEEDED_PATTERN.test(line) && !SUMMARY_PATTERN.test(line));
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
  return listItems(pattern.exec(plan)?.[1] ?? "").filter((item) => !NONE_ITEM_PATTERN.test(item.replace(/^\**/, "")));
}

export function criteriaOf(description: string): string[] {
  const lines = description.split(/\r?\n/);
  const start = lines.findIndex((line) => CRITERIA_HEADING_PATTERN.test(line));
  if (start === -1) return [];
  const criteria: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.trim()) {
      if (criteria.length > 0) break;
      continue;
    }
    const item = CRITERION_ITEM_PATTERN.exec(line)?.[1]?.trim();
    if (!item) break;
    criteria.push(item);
  }
  return criteria;
}

export function acceptanceProofOf(review: string): string | null {
  const section = ACCEPTANCE_PROOF_PATTERN.exec(review)?.[1]?.trim();
  return section ? section : null;
}

export function proofGapOf(review: string, criteria: readonly string[]): string | null {
  if (criteria.length === 0) return null;
  const section = acceptanceProofOf(review);
  if (!section) return "the review has no `## Acceptance criteria` section proving each criterion";
  const lines = section.split(/\r?\n/);
  const unproven = lines.map((line) => UNPROVEN_ITEM_PATTERN.exec(line)?.[1]?.trim() ?? "").filter(Boolean);
  if (unproven.length > 0) return `these criteria are not shown met yet: ${unproven.join("; ")}`;
  const reported = lines.filter((line) => PROOF_ITEM_PATTERN.test(line)).length;
  if (reported < criteria.length) return `the review proves ${reported} of the ${criteria.length} criteria; every one needs its own line`;
  return null;
}

export function planDecisionsOf(plan: string): string[] {
  return sectionItems(plan, PLAN_DECISIONS_PATTERN);
}

export function planNeedsPersonOf(plan: string): string[] {
  return sectionItems(plan, PLAN_NEEDS_PERSON_PATTERN);
}

export function planAcceptanceOf(plan: string): string[] {
  return sectionItems(plan, PLAN_ACCEPTANCE_PATTERN)
    .map((item) => ADDED_COMMAND_PATTERN.exec(item)?.[1]?.trim() ?? "")
    .filter((command) => command.length > 0 && command.length <= MAX_ACCEPTANCE_COMMAND_LENGTH)
    .slice(0, MAX_ACCEPTANCE_COMMANDS);
}

export function baselineProblemOf(results: readonly CheckResult[]): string | null {
  const timedOut = results.filter((result) => result.isTimedOut).map((result) => `\`${result.command}\``);
  const passing = results.filter((result) => !result.isTimedOut && result.exitCode === 0).map((result) => `\`${result.command}\``);
  const problems: string[] = [];
  if (passing.length > 0) problems.push(`these acceptance commands already pass on the code before the change, so they cannot prove this task: ${passing.join(", ")}. Make each one check what the task changes (for a model answer, the content the answer must hold) and exit non-zero when it is missing`);
  if (timedOut.length > 0) problems.push(`these acceptance commands ran longer than ${CHECK_TIME_LIMIT}, where Agent Fleet stops a check: ${timedOut.join(", ")}. Make them faster, for example fewer rows or runs`);
  return problems.length > 0 ? problems.join("; and ") : null;
}

export function readReviewVerdict(review: string): ReviewVerdict | null {
  const word = VERDICT_PATTERN.exec(review)?.[1]?.toLowerCase() ?? "";
  return VERDICTS[word] ?? null;
}

export class TaskCoordinator {
  private readonly host: TaskHost;
  private readonly tasksRoot: string;
  private readonly tasks: Map<string, Task>;
  private readonly summarizing = new Set<string>();
  private readonly summarizedReasons = new Map<string, string>();

  constructor(host: TaskHost, tasksRoot: string, tasks: readonly Task[]) {
    this.host = host;
    this.tasksRoot = tasksRoot;
    this.tasks = new Map(tasks.map((task) => [task.id, task]));
  }

  listTasks(): Task[] {
    return [...this.tasks.values()];
  }

  markInterruptedTasks(): void {
    for (const task of this.tasks.values()) {
      if (task.stage === "needs-input") {
        this.park(task.id, task.readinessNote ?? "The task needed more information");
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
      const hasActiveRun = [...task.planRunIds, ...task.devRunIds, task.reviewRunId ?? "", recoveryRunId]
        .filter((runId) => runId.length > 0)
        .some((runId) => ["queued", "running"].includes(this.host.requireRun(runId).status));
      if (isWaitingOnAgent && !hasActiveRun) this.requeueAtCurrentStep(task.id);
    }
  }

  async createTask(input: NewTask): Promise<Task> {
    this.host.requireProject(input.homeProjectId);
    const { hold, fixesPullRequest, ...fields } = input;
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
      stage: "on-hold",
      source: input.source,
      fixesPullRequest: fixesPullRequest ?? null,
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
    await this.check(task.id);
    return this.requireTask(task.id);
  }

  private async check(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const supervisor = this.host.supervisorAgent();
    const restingStage = task.isHeld ? "on-hold" : "backlog";
    const isFeature = task.integrationBranch !== null;
    this.update(taskId, { stage: restingStage, isChecked: !supervisor || isFeature, checkRunId: null });
    await this.host.persist();
    if (!supervisor || isFeature) return;
    try {
      await this.startReadinessCheck(taskId, supervisor);
    } catch (error) {
      this.host.reportError(`Could not check task ${taskId} yet; it is checked when it is started or its turn comes`, error);
    }
  }

  private isCheckRunning(task: Task): boolean {
    return task.checkRunId !== null && ["queued", "running"].includes(this.host.requireRun(task.checkRunId).status);
  }

  async updateTask(taskId: string, draft: TaskDraft): Promise<Task> {
    const task = this.requireTask(taskId);
    if (!EDITABLE_STAGES.has(task.stage)) throw new TaskError(`Task ${taskId} is ${task.stage}; only tasks On hold, in the backlog, waiting for input or Stopped can be edited`);
    const validated = this.validateDraft(draft, taskId);
    this.assertValidParent(validated.parentId, task.homeProjectId, taskId);
    if (task.integrationBranch && !validated.integrationBranch) throw new TaskError("A parent task keeps its integration branch");
    if (task.stage === "backlog") this.assertNoHeldDependency(validated.dependsOn);
    const children = this.listTasks().filter((candidate) => candidate.parentId === taskId).map((child) => child.id);
    const dependsOn = validated.integrationBranch ? [...new Set([...validated.dependsOn, ...children])] : validated.dependsOn;
    const isWaitingForInput = task.stage === "needs-input";
    const next = this.update(taskId, { ...validated, dependsOn, isChecked: false, ...(isWaitingForInput ? { readinessNote: null } : {}) });
    this.linkToParent(taskId, task.parentId, validated.parentId);
    await this.host.persist();
    if (!isWaitingForInput && next.stage !== "backlog" && next.stage !== "on-hold") return next;
    await this.check(taskId);
    return this.requireTask(taskId);
  }

  removeTask(taskId: string): void {
    const task = this.requireTask(taskId);
    if (this.listTasks().some((candidate) => candidate.parentId === taskId)) throw new TaskError(`Task ${taskId} still has sub-tasks; delete or move them first`);
    this.linkToParent(taskId, task.parentId, null);
    this.tasks.delete(taskId);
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
    for (const task of members) {
      if (task.steps.length > 0) this.update(task.id, { diagnosisCount: 0, recovery: null, failureKind: null });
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
    const step = task.steps[task.stepIndex];
    const where = step ? `at the ${STEP_LABELS[step.role]} step, skipping the steps after it,` : "while opening the pull request";
    const passed = `Passed by a person ${where} after it stopped with: ${task.failureSummary ?? task.failureReason ?? "no reason recorded"}`;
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
      passedSteps: [...task.passedSteps, passed],
    });
    await this.host.persist();
    await this.complete(taskId);
    return this.requireTask(taskId);
  }

  async reopen(taskId: string, note: string): Promise<Task> {
    const task = this.requireStage(taskId, "done");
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
    const supervisor = this.host.supervisorAgent();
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

  private validateDraft(draft: TaskDraft, taskId: string | null): TaskDraft {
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
      throw new TaskError(`The goal measures the result with ${unaccepted.map((script) => `\`${script}\``).join(", ")}, but no acceptance command runs it. Add the command that runs it as an acceptance command, written to exit non-zero when the result misses its threshold and to finish within ${CHECK_TIME_LIMIT}: Agent Fleet runs it itself, on the code before the change, where it must fail, and after the change, where it must pass`);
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
    return { ...draft, title, description: draft.description.trim(), acceptance, dependsOn, targetBranch, parentId, integrationBranch };
  }

  private async startReadinessCheck(taskId: string, supervisor: AgentProfile): Promise<void> {
    const task = this.requireTask(taskId);
    const home = this.host.requireProject(task.homeProjectId);
    const prompt = [
      `You are the supervisor deciding whether agent-fleet task "${task.title}" is ready for unattended agents. Do not change anything.`,
      `Main repository: ${home.name} (you are in a copy of it).`,
      `Task description:\n${task.description || "(empty)"}`,
      `Goal for the implement step: ${task.goal ? task.goal.condition : "(none given; the developer will loop on the plan's acceptance criteria)"}`,
      `Developers and the only shell commands each may run:\n${this.host.describeDevelopersFor(home.id)}`,
      describeAgent(supervisor, this.host.sharedSkillsOf(home.id)),
      `This repository's own rules for writing tasks, acceptance criteria and proof are in \`${TASK_GUIDE_PATH}\` in your working directory when that file exists. Judge the task against them first; the rules below apply only where the repository says nothing.`,
      "Check that the goal and the acceptance commands together prove every 'Done when' line of the task; a line with no proof makes the task not ready, so name it.",
      "Ready means: the outcome is clear enough to tell finished from unfinished, and it can be proven with the developers' allowed commands or by reading files. A vague wish, a missing acceptance check, or a goal that needs commands nobody may run is not ready.",
      `Acceptance commands Agent Fleet will run itself in the worktree, with the repository's real .env, before the work may land: ${task.acceptance.length > 0 ? task.acceptance.map((command) => `\`${command}\``).join(", ") : "none"}. Repository gates it also runs: ${this.host.gatesOf(home.id).map((command) => `\`${command}\``).join(", ") || "none"}.`,
      "Also not ready: acceptance criteria that contradict each other (name both); a goal that asks for git, an exit code, the whole test suite or the full output; core behaviour pushed to manual checks although a command could check it on this machine; and a task whose result comes from a model or a real service but that has no acceptance command running the code path the product really uses (not an internal helper). Say exactly what to add or change.",
      "An acceptance command must check what the task changes, print the input it used and the output it got (for a chat feature, each question and the answer or block returned), and exit non-zero when the result is missing: for a model's answer, the content the answer must hold for the case described (for example a guest who is not signed in), never only that an answer exists. Agent Fleet runs every acceptance command on the code before the change right after you, and sends the task back to its author when one already passes there or runs longer than 15 minutes.",
      "Judge risk by the change: high for auth, payments, data migrations, contract changes (openapi.yaml, ERD.md), CI or release; medium for ordinary product logic, caching, prompts, config; low for docs, copy, tests or small isolated fixes.",
      "Also read the repository's pull-request rules (CI workflows triggered on pull_request, CLAUDE.md, CONTRIBUTING) and write the commit and PR title in the format they require. If those rules require the pull request to link a GitHub issue and the task names none (as #123 or an issue URL), the task is not ready: ask for the issue number.",
      "End your reply with exactly these four lines:",
      "Readiness: ready | needs-input",
      "Risk: low | medium | high",
      "Commit: <type>(<scope>): <imperative description, lowercase, under 72 characters>",
      "Reasons: <one line; when needs-input, say exactly what the task author must add>",
    ].join("\n");
    const run = await this.host.startTaskRun({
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

  private async finishReadinessCheck(taskId: string, runId: string): Promise<void> {
    const verdict = readReadinessVerdict(await this.host.finalMessageOf(runId));
    const baselineProblem = await this.checkAcceptanceAtBase(taskId, runId);
    await this.host.removeRunWorktree(runId);
    const task = this.requireTask(taskId);
    const isReady = verdict?.isReady === true;
    const reasons = verdict?.reasons || (verdict ? "" : "The supervisor did not give a readiness verdict");
    const readinessNote = isReady ? reasons || null : `Not clear yet; a planner resolves it before development: ${reasons}`;
    this.update(taskId, {
      stage: task.isHeld ? "on-hold" : "backlog",
      isChecked: true,
      checkRunId: null,
      risk: task.risk ?? verdict?.risk ?? DEFAULT_RISK,
      readinessNote: baselineProblem ? `${BASELINE_NOTE_PREFIX} ${baselineProblem} A planner writes commands that do.${readinessNote ? ` Also: ${readinessNote}` : ""}` : readinessNote,
      commitTitle: verdict?.commitTitle ?? null,
      isUnclear: !isReady || baselineProblem !== null,
    });
    await this.host.persist();
  }

  private async checkAcceptanceAtBase(taskId: string, runId: string): Promise<string | null> {
    const task = this.requireTask(taskId);
    if (task.acceptance.length === 0) return null;
    let results: CheckResult[] | null;
    try {
      results = await this.host.acceptanceAtBase(runId, task.acceptance);
    } catch (error) {
      this.host.reportError(`Could not run the acceptance commands of task ${taskId} on the code before the change`, error);
      return null;
    }
    if (!results) return null;
    const path = join(this.taskDirectory(taskId), BASELINE_FILE);
    await writeFile(path, `# Acceptance commands on the code before the change\n\nRun by Agent Fleet in a copy of the target branch, with the repository's real .env, before any work started. Each must fail here and pass after the change.\n\n${this.host.maskSecrets(results.map(describeResult).join("\n"))}\n`, "utf8");
    const problem = baselineProblemOf(results);
    return problem ? `Agent Fleet ran them on the code before the change (output: ${path}): ${problem}.` : null;
  }

  private baselinePath(taskId: string): string {
    return join(this.taskDirectory(taskId), BASELINE_FILE);
  }

  private async begin(taskId: string, risk: TaskRisk): Promise<void> {
    const task = this.requireTask(taskId);
    const isSubTask = task.parentId !== null && task.mode.kind === "auto";
    const workflow = this.host.workflowFor(task, isSubTask ? SUB_TASK_WORKFLOW_RISK : risk);
    const skipsPlanning = task.integrationBranch !== null || task.parentId !== null;
    const withoutPlanning = skipsPlanning ? workflow.steps.filter((step) => step.role !== "plan") : workflow.steps;
    const plannerAgent = this.host.plannerAgent();
    const planner = this.host.workflowFor(task, SUB_TASK_WORKFLOW_RISK).steps.find((step) => step.role === "plan") ?? (plannerAgent ? { role: "plan" as const, agentId: plannerAgent.id, waitForApproval: false } : undefined);
    const needsPlanning = task.isUnclear && !withoutPlanning.some((step) => step.role === "plan") && planner !== undefined;
    const steps = needsPlanning && planner ? [planner, ...withoutPlanning] : withoutPlanning;
    if ((task.readinessNote ?? "").startsWith(BASELINE_NOTE_PREFIX) && !steps.some((step) => step.role === "plan")) {
      this.update(taskId, { stage: "needs-input", readinessNote: `${task.readinessNote} No planner can rewrite them in this workflow: fix the task with update_task; it is checked again.` });
      await this.host.persist();
      return;
    }
    const workflowName = isSubTask ? `${workflow.name}, no plan (feature part)` : workflow.name;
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
    return {
      plan: await this.readDocument(task.planPath),
      review: await this.readDocument(task.reviewPath),
      diagnosis: await this.readDocument(join(directory, DIAGNOSIS_FILE)),
      checks: await this.readDocument(join(directory, CHECK_EVIDENCE_FILE)),
      pullRequest: await this.readDocument(join(directory, PR_BODY_FILE)),
      proof: await this.readDocument(join(directory, PROOF_FILE)),
      verification: await this.readDocument(task.verification?.path ?? join(directory, VERIFICATION_FILE)),
    };
  }

  async onRunFinished(run: Run): Promise<void> {
    if (!run.taskId) return;
    const task = this.tasks.get(run.taskId);
    if (!task) return;
    if (run.role === "supervise" && task.checkRunId !== run.id) {
      await this.host.removeRunWorktree(run.id);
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
    if (run.role === "dev" && run.goalOutcome === "not-met") {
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
    if (run.role === "review") await this.finishReview(task.id);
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
      const repoOrder = task.repoOrder.length > 0 ? task.repoOrder : [[task.homeProjectId]];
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
    const directory = this.taskDirectory(taskId);
    const previousPlan = task.planPath ? `\nRevise the existing plan at ${task.planPath}; the user asked for these changes:\n${task.revisionNote ?? ""}\n` : "";

    const prompt = [
      `You are the planner for agent-fleet task "${task.title}".`,
      task.description ? `\nTask description:\n${task.description}\n` : "",
      previousPlan,
      task.isUnclear && task.readinessNote ? `Before planning, gaps were found in this task. Resolve each one from the code and the repositories, choose the option that fits the existing design, and record every choice under ## Decisions: ${task.readinessNote}` : "",
      `The task's acceptance commands, which Agent Fleet runs itself before the work may land: ${task.acceptance.length > 0 ? task.acceptance.map((command) => `\`${command}\``).join(", ") : "none"}.`,
      describeAgent(agent, this.host.sharedSkillsOf(home.id)),
      "Plan this task. You run unattended: never ask questions; put anything unclear under Open Questions.",
      "Before the task breakdown, write a `## Real path` section: for each acceptance criterion, follow what the user does (the question asked, the button tapped) through the code the product really runs, from the entry point through routing and the agent or function that answers to the tools, prompts and data it reads, with file and line, for the exact case the criterion describes (for example a guest who is not signed in). Say where this task's change enters that path. If the change never reaches it, for example data the answering agent never reads or a step that stops the user before it, say so plainly: the task would pass its checks and still not work.",
      "Check every threshold and check of the task against the code as it is now: one that would already pass before the change proves nothing; say so.",
      "Decide every open choice yourself; nobody answers questions while the task runs. End the plan with three sections:",
      "- `## Decisions`: every choice that changes what gets built or how it is proven, such as a change that never reaches the real path, criteria that contradict each other, or a check that already passes before the change. Pick the option that keeps every acceptance criterion and number, and widen the change to the real path when that is what makes the task work. One `- ` line each: the decision, then ` — ` and the reason. Write `- None` when there is none. Agent Fleet records them on the task and in the pull request for the owner to check.",
      `- \`## Acceptance commands\`: only when the task's acceptance commands cannot prove it or a criterion has none. Give the full replacement list, one \`- \` line each starting with the exact shell command in backticks, run from the repository root with the real .env (a script or test the developer must add counts). Each must check the criterion's real result, exit non-zero when it is missing, fail on the code as it is now and finish within ${CHECK_TIME_LIMIT}. Agent Fleet runs them on the code as it is now before development. Leave the section out to keep the task's commands.`,
      "- `## Needs a person`: only what no agent can do: a missing credential or permission, a server or production change, a change under deploy/ or .github/. One `- ` line each, or `- None`. Anything listed stops the task until a person acts.",
      `Write the plan to exactly ${join(directory, PLAN_FILE)} (this replaces any default location a skill uses).`,
      `Then write ${join(directory, ORDER_FILE)} as JSON {"order": [["repo-name", ...], ...]}: the repositories that need changes, in the order they must change; repositories in the same inner list can change at the same time.`,
      `Use only these repository names (the first is the current directory):\n${describeRepositories([home, ...others])}`,
      "Do not change any code.",
    ].join("\n");

    const run = await this.host.startTaskRun({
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
    this.update(taskId, { planPath, repoOrder: order });
    this.recordPlannerDecisions(taskId, planDecisionsOf(plan));
    const acceptanceProblem = await this.takePlannedAcceptance(taskId, planAcceptanceOf(plan));
    const forPerson = planNeedsPersonOf(plan);
    if (acceptanceProblem || forPerson.length > 0) {
      const lines = [acceptanceProblem, ...forPerson.map((item) => `- ${item}`)].filter(Boolean).join("\n");
      this.update(taskId, { stage: "needs-input", readinessNote: `Only a person can move this task on (plan: ${planPath}):\n${lines}\nWhen it is done, fix the task with update_task if needed; it is checked and planned again.`, revisionNote: "A person acted on what the last plan listed under Needs a person; check it is done and plan again." });
      await this.host.persist();
      return;
    }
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

  private async takePlannedAcceptance(taskId: string, commands: readonly string[]): Promise<string | null> {
    const task = this.requireTask(taskId);
    if (commands.length === 0 || JSON.stringify(commands) === JSON.stringify(task.acceptance)) {
      return (task.readinessNote ?? "").startsWith(BASELINE_NOTE_PREFIX) ? "The planner did not replace the acceptance commands that cannot prove the task." : null;
    }
    const contradicted = task.goal ? contradictedCommands(task.goal.condition, commands) : [];
    if (contradicted.length > 0) return `The planner's acceptance commands contradict the goal: ${contradicted.map((command) => `\`${command}\``).join(", ")}.`;
    const planRunId = task.planRunIds.at(-1);
    const results = planRunId ? await this.host.acceptanceAtBase(planRunId, commands) : null;
    if (results) {
      const path = this.baselinePath(taskId);
      await writeFile(path, `# Acceptance commands on the code before the change\n\nThe planner's commands, run by Agent Fleet in a copy of the target branch with the repository's real .env. Each must fail here and pass after the change.\n\n${this.host.maskSecrets(results.map(describeResult).join("\n"))}\n`, "utf8");
      const problem = baselineProblemOf(results);
      if (problem) return `The planner's acceptance commands cannot prove the task either (output: ${path}): ${problem}.`;
    }
    const note = `Acceptance commands replaced by: ${commands.map((command) => `\`${command}\``).join(", ")}`;
    const decisions = [...this.requireTask(taskId).decisions, { by: "planner" as const, note: note.slice(0, MAX_DECISION_LENGTH), reason: null, at: this.host.now().toISOString() }];
    const fits = !task.goal || fullGoal(task.goal.condition, decisions).length <= GOAL_CONDITION_LIMIT;
    this.update(taskId, { acceptance: [...commands], ...(fits ? { decisions } : {}), readinessNote: null });
    return null;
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
        describeConflictMerge(task),
        describeReopen(task),
        describeDecisions(task),
        this.describeChecks(task, projectId),
        "You run unattended: never ask questions. If something blocks you, write what blocks you and stop.",
        `Prove the change the way this repository's own rules say: if \`${TASK_GUIDE_PATH}\` exists in your working directory, read it first and follow its rules for acceptance criteria, proof and tests. Where it says nothing, write tests for the feature itself: tests that drive the behaviour this task is about through the code path the product really uses and check its result (for a journey question, ask that question and check the journey block or answer it produces), not tests of internal helpers or of unrelated code. Run those tests and the task's acceptance commands; do not run the repository's whole suites, Agent Fleet runs its gates itself. Quote the summary line each command prints, not the full output. git is not available to you, so never claim anything that needs it, such as a diff, an unchanged file or a branch name. Write the tests from the task's acceptance criteria, one or more per criterion, each checking what that criterion promises (for a UI change, render the real component or page and assert what the user sees and can do); keep them in the repository, because passing them is part of done and the repository's gates run them again. When a test fails, fix the code, not the test. Make every check you add print what it proves, so a person can read it: for anything a user asks or sees, print the exact input and the output the feature gave (the question asked and the answer or block returned). Do not build fake services or simulated environments to make an integration or live check look passed. A real model that one of your allowed commands calls, such as an eval script, is reachable: when the task's result comes from a model, run that command and quote its summary lines; a threshold it misses is a failure to fix, not an environment problem. The repository's .env holds real keys, so a service those keys reach (a model, an embedding API, a database URL in it) is reachable: run the real check before you say a service is unreachable, and quote its exact error if it fails. Only a service with no key or address in .env counts as unreachable.`,
        "The repository's .env is in place for the code to load; never read, print or copy it.",
        "Do not try to run git; agent-fleet commits and gathers your work.",
      ].join("\n");
      const goal = this.goalFor(task, project, agent);
      const run = await this.host.startTaskRun({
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
    for (const runId of superseded) await this.host.removeRunWorktree(runId);
    this.update(taskId, { devRunIds: devRunIds.filter((runId) => !superseded.includes(runId)) });
  }

  private goalFor(task: Task, project: Project, agent: AgentProfile): string | null {
    if (task.goal && project.id === task.homeProjectId) return fullGoal(task.goal.condition, task.decisions);
    if (!task.planPath || agent.commandAllowlist.length === 0) return null;
    return fullGoal(`Every acceptance criterion in ${task.planPath} that belongs to ${project.name} is met, each one shown by running its check in this session and seeing it pass.`, task.decisions);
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
    if (acceptance.length > 0) {
      lines.push(`When you finish, Agent Fleet itself runs the task's acceptance commands in this worktree, with the repository's real .env, and sends the work back to you if any fails, whatever you report: ${acceptance.map((command) => `\`${command}\``).join(", ")}. Run them yourself before you finish; each must finish within ${CHECK_TIME_LIMIT}.`);
      if (existsSync(this.baselinePath(task.id))) lines.push(`On the code before the change they failed, as they must; that output is ${this.baselinePath(task.id)}.`);
    }
    if (gates.length > 0) lines.push(`Agent Fleet also runs the repository's gates itself: ${gates.map((command) => `\`${command}\``).join(", ")}. Do not run them yourself and do not report on them: they are not part of your goal.`);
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
    const outcome = await this.host.verify(taskId);
    const path = await this.writeVerification(taskId, outcome);
    if (!path) {
      this.update(taskId, { verification: null });
      return true;
    }
    const previous = this.requireTask(taskId).verification;
    const isSameFailure = !outcome.passed && previous !== null && !previous.passed && previous.failures.join("\n") === outcome.failures.join("\n");
    const repeats = isSameFailure ? previous.repeats + 1 : 0;
    this.update(taskId, { verification: { passed: outcome.passed, path, at: this.host.now().toISOString(), failures: outcome.failures, repeats } });
    if (repeats + 1 < MAX_NO_PROGRESS_ROUNDS) return true;
    await this.recoverOrPark(taskId, "review", `The same checks failed ${repeats + 1} rounds in a row, so the developer is not making progress: ${outcome.failures.join("; ")}. Their output is ${path}`);
    await this.host.persist();
    return false;
  }

  private async startReview(taskId: string): Promise<void> {
    if (!(await this.verify(taskId))) return;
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
    const prompt = [
      `You are the reviewer for agent-fleet task "${task.title}".`,
      task.planPath ? `The intent is the plan at ${task.planPath}.` : `The intent is the task:\n${task.description || task.title}`,
      task.reopenNote ? `A person reopened this task after it was marked done, because:\n${task.reopenNote}\nThe diffs show only the work since then. Block if the note is not dealt with.` : "",
      task.decisions.length > 0 ? `${describeDecisions(task)}\nJudge the work against these decisions; following one is never a finding.` : "",
      task.verification
        ? `Agent Fleet ran the repository's gates and the task's acceptance commands itself, in the worktrees with the real .env. Their real output is ${task.verification.path}. ${task.verification.passed ? "They passed." : `These failed: ${task.verification.failures.join("; ")}. A failed check is always blocking, whatever the developer reported.`} Judge every acceptance criterion against that real output and the code, not against what the developer says: block when nothing shows a criterion met on the code path the product really uses, for example a check that calls an internal helper instead of the real entry point.`
        : "No gate or acceptance command is set for this task, so judge every acceptance criterion against the code and the developer's evidence; block when nothing shows a criterion met on the code path the product really uses.",
      `Judge the proof by this repository's own rules in \`${TASK_GUIDE_PATH}\` (inside the worktrees) when that file exists.`,
      "Judge each acceptance criterion on what the feature really produces for the case the criterion describes: for an answer, read the answer it gives and check it holds what the criterion promises; for a UI, what the user sees and can do. Hashes, greps, counts and 'the answer is not empty' never prove such a criterion on their own, and a number that already passed before the change proves nothing.",
      existsSync(this.baselinePath(taskId)) ? `The acceptance commands' output on the code before the change, which must differ from the output after it, is ${this.baselinePath(taskId)}.` : "",
      `If a criterion is not proven well enough, add a check for it under a \`## Added checks\` heading, one \`- \` line each, that starts with the exact shell command in backticks and then says what it proves. Agent Fleet runs each such command itself in the developer's worktree, from the repository root with the real .env, on every later round, and sends the work back while it fails. So the command must use only files in the repository (a test or script the developer must add to the repository counts), exit non-zero when the criterion is not met, finish within ${CHECK_TIME_LIMIT}, and agree with the task's goal. An added check only proves a criterion the task already has; never add a new requirement, number or threshold. A line that does not start with a command is ignored.`,
      `The changes, one diff per repository, are:\n${diffPaths.join("\n")}`,
      "The repositories with the changes applied are among the extra directories you can read.",
      describeAgent(agent, this.host.sharedSkillsOf(task.homeProjectId)),
      "Also check that the repositories still agree with each other (API contracts, shared types, env keys).",
      criteriaOf(task.description).length > 0
        ? [
            "Start the report with a `## Acceptance criteria` section that the task's owner reads first, in the pull request. For each criterion below, in this order, write:",
            "- a line `- [x] <criterion>` when real output shows it met, `- [ ] <criterion>` when it is not met or nothing shows it, or `- [manual] <criterion>` only when no command on this machine can check it (then also list it under the manual checks);",
            "- under it, an indented `Proof:` line naming the command or test that shows it;",
            "- then an indented fenced block with the real output lines that show it, copied from Agent Fleet's own output or a test run, never written by you. For anything a user asks or sees (a chat question, a screen, a message), the block holds the exact input and the output the feature gave, for example the question asked and the answer or journey block returned.",
            "Any `- [ ]` line makes the verdict blocking; the developer then makes a check print what the criterion needs. The criteria:",
            ...criteriaOf(task.description).map((criterion, index) => `${index + 1}. ${criterion}`),
          ].join("\n")
        : "",
      `Write your report to exactly ${reviewPath}. Name file and line for every finding.`,
      "The developer also runs unattended, with no real environment, credentials or person to ask. Block only on problems the developer can fix in code with the tools it has. Checks that need a running environment, real services, credentials or a person go under a `## Manual checks for the person merging` section; they never make the verdict blocking.",
      "Just before the verdict, write one line `Summary: <one or two short sentences in Vietnamese, in plain words for the task's owner: what must be fixed and why it matters, or that the change is fine>`; no file paths or jargon there.",
      "The last line of the report must be exactly `Verdict: blocking` if anything must be fixed before this work is gathered, otherwise `Verdict: clear`.",
      "Do not change any code. You run unattended: never ask questions.",
    ]
      .filter(Boolean)
      .join("\n");
    const devWorktrees = task.devRunIds.map((runId) => this.host.requireRun(runId).worktreePath).filter((path): path is string => path !== null);
    const run = await this.host.startTaskRun({ taskId, role: "review", projectId: task.homeProjectId, agentId: agent.id, prompt, instructions: null, goalRounds: null, reuseRunId: null, extraDirs: [directory, ...devWorktrees] });
    this.update(taskId, { stage: "reviewing", reviewRunId: run.id, reviewPath: null, reviewVerdict: null, reviewSummary: null });
    await this.host.persist();
  }

  private async finishReview(taskId: string): Promise<void> {
    const reviewPath = join(this.taskDirectory(taskId), REVIEW_FILE);
    const review = await this.readMasked(reviewPath);
    const reviewVerdict = review ? readReviewVerdict(review) : null;
    const reviewSummary = review ? (SUMMARY_PATTERN.exec(review)?.[1]?.trim() ?? null) : null;
    const verification = this.requireTask(taskId).verification;
    const isCheckFailing = verification !== null && !verification.passed;
    const proofGap = review ? proofGapOf(review, criteriaOf(this.requireTask(taskId).description)) : null;
    const verdict = isCheckFailing || proofGap ? "blocking" : reviewVerdict;
    const summary = isCheckFailing && reviewVerdict === "clear"
      ? `Review không thấy lỗi, nhưng kiểm thật của Agent Fleet vẫn fail: ${verification.failures.join("; ")}`
      : proofGap && reviewVerdict === "clear"
        ? `Chưa có bằng chứng cho từng tiêu chí: ${proofGap}`
        : reviewSummary;
    this.update(taskId, { reviewPath: review?.trim() ? reviewPath : null, reviewVerdict: verdict, reviewSummary: summary || null });
    if (review) await this.addEvaluatorChecks(taskId, review);
    if (verdict === "clear") {
      await this.finishStep(taskId);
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
    const stepAgent = this.host.requireAgent(devStep.agentId);
    const directory = this.taskDirectory(taskId);
    const replacements = new Map<string, string>();
    for (const previousId of task.devRunIds) {
      const previous = this.host.requireRun(previousId);
      const project = this.host.requireProject(previous.projectId);
      const agent = this.host.devAgentFor(project.id) ?? stepAgent;
      const goal = this.goalFor(task, project, agent);
      const instructions = [
        `You are the developer for agent-fleet task "${task.title}" in repository ${project.name}, round ${task.reviewRound + 2}.`,
        `A reviewer found problems. Their report is ${reviewPath}: fix every Important finding that concerns ${project.name}, and any class of bug it names, in every place it occurs. Ignore findings about other repositories.`,
        "Your earlier work is already in this worktree; build on it rather than starting over.",
        task.verification ? `Agent Fleet ran the repository's gates and the task's acceptance commands itself; their real output is ${task.verification.path}. ${task.verification.passed ? "They passed." : `These failed and must pass: ${task.verification.failures.join("; ")}.`}` : "",
        describeDecisions(task),
        this.describeChecks(task, project.id),
        describeAgent(agent, this.host.sharedSkillsOf(project.id)),
        "You run unattended: never ask questions. Do not try to run git; agent-fleet commits and gathers your work.",
      ].join("\n");
      const run = await this.host.startTaskRun({
        taskId,
        role: "dev",
        projectId: project.id,
        agentId: agent.id,
        prompt: goal ? `/goal ${goal}` : instructions,
        instructions: goal ? `${instructions}\n${GOAL_VERDICT_INSTRUCTION}` : null,
        goalRounds: goal ? (task.goal?.rounds ?? DEFAULT_GOAL_ROUNDS) : null,
        reuseRunId: previousId,
        extraDirs: [directory],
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
    if (task.diagnosisCount >= MAX_DIAGNOSES || task.devRunIds.length === 0) {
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
    const verificationPath = await this.writeVerification(taskId, await this.host.verify(taskId));
    const developerLogPath = join(directory, DEVELOPER_LOG_FILE);
    await writeFile(developerLogPath, `# What the developer's last run did, newest last\n\n${this.host.maskSecrets(await this.host.developerLogOf(taskId))}\n`, "utf8");
    const prompt = [
      `You are the diagnostician for agent-fleet task "${task.title}". It is about to stop because: ${reason}`,
      `The developer's last run, as a log of what it said and ran, newest last: ${developerLogPath}. Every claim you make about what the developer could or could not do (reach a service, use a key or a database, run a command) must quote the line of that log or of Agent Fleet's own output that shows it; when the log shows the developer did something, never say it could not.`,
      task.planPath ? `The intent is the plan at ${task.planPath}.` : `The intent is the task:\n${task.description || task.title}`,
      `The allowed checks were just run twice in the same environment, in the task's worktree and at the base commit without the task's changes: ${evidencePath}`,
      verificationPath ? `The task's acceptance commands and the repository's gates, run by Agent Fleet itself just now in the task's worktree: ${verificationPath}` : "",
      "Treat what the developer reported (passed, PASS, done, works) as unverified. Trust only output Agent Fleet ran itself and what you read in the code, and say so plainly when that output contradicts the developer.",
      `Judge the proof by this repository's own rules in \`${TASK_GUIDE_PATH}\` (inside the worktrees) when that file exists.`,
      task.reviewPath ? `The last review report is ${task.reviewPath}.` : "",
      `The task's worktrees, with its changes, are among the extra directories you can read: ${devWorktrees.join(", ")}`,
      describeFeatureWorktree(task),
      conflicted.length > 0 ? `agent-fleet merged the feature's integration branch into the worktree and left conflict markers in: ${conflicted.join(", ")}` : "",
      task.diagnosisNote ? `An earlier diagnosis said: ${task.diagnosisNote}. Its approach did not work; find a different one.` : "",
      "Find the root cause; do not restate the symptom. A check that fails at the base commit too, or fails because of a missing file, path, service, credential or setting, is an environment or pre-existing problem, not the task's code.",
      `Write your report to exactly ${diagnosisPath}: the root cause with evidence (file and line, output lines), then a "## Next approach" section with a concrete plan the developer has not tried. Never include secret values.`,
      FAILURE_RULES,
      "End the report with exactly three lines: `Summary: <one or two short sentences in Vietnamese, in plain words for the task's owner: what went wrong and what they need to do; no file paths, command output or jargon>`, then `Needed: <exactly what a person must do, or nothing for code and conflict>`, then `Diagnosis: code|conflict|environment|permission|spec`.",
      "Do not change any code. You run unattended: never ask questions.",
    ]
      .filter(Boolean)
      .join("\n");
    const run = await this.host.startTaskRun({ taskId, role: "diagnose", projectId: task.homeProjectId, agentId: agent.id, prompt, instructions: null, goalRounds: null, reuseRunId: null, extraDirs: [directory, ...devWorktrees] });
    this.update(taskId, { stage: "developing", diagnosisCount: task.diagnosisCount + 1, recovery: { kind, reason, runId: run.id }, failureSummary: null });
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
    if (run.status !== "succeeded" || !diagnosis || !FIXABLE_DIAGNOSES.has(diagnosis)) {
      this.update(taskId, { recovery: null });
      const neededLine = needed && !/^nothing\b/i.test(needed) ? `\nNeeded: ${needed}` : "";
      this.stopForAutomaticFix(taskId, `${diagnosis ?? "undiagnosed"}: ${summary || recovery.reason}${neededLine}\n(report: ${diagnosisPath})`, diagnosis);
      return;
    }
    await this.startRecoveryRound(taskId, recovery, diagnosisPath);
  }

  private async startRecoveryRound(taskId: string, recovery: TaskRecovery, diagnosisPath: string): Promise<void> {
    const task = this.requireTask(taskId);
    const devStep = task.steps.find((step) => step.role === "dev");
    if (!devStep) throw new TaskError(`Task ${taskId} has no Develop step to recover with`);
    if (this.stopIfGoalTooLong(taskId)) {
      await this.host.persist();
      return;
    }
    const stepAgent = this.host.requireAgent(devStep.agentId);
    const directory = this.taskDirectory(taskId);
    const replacements = new Map<string, string>();
    for (const previousId of task.devRunIds) {
      const previous = this.host.requireRun(previousId);
      const project = this.host.requireProject(previous.projectId);
      const agent = this.host.devAgentFor(project.id) ?? stepAgent;
      const goal = this.goalFor(task, project, agent);
      const instructions = [
        `You are the developer for agent-fleet task "${task.title}" in repository ${project.name}. Earlier attempts stopped: ${recovery.reason}`,
        `A diagnosis found the root cause and a new approach: ${diagnosisPath}. Follow its "Next approach"; do not repeat what already failed.`,
        "Your earlier work is already in this worktree; build on it rather than starting over. Resolve any conflict markers so both sides keep working.",
        describeFeatureWorktree(task),
        describeDecisions(task),
        this.describeChecks(task, project.id),
        describeAgent(agent, this.host.sharedSkillsOf(project.id)),
        `Prove the change the way this repository's own rules say: if \`${TASK_GUIDE_PATH}\` exists in your working directory, read it first and follow its rules for acceptance criteria, proof and tests. Where it says nothing, write tests for the feature itself: tests that drive the behaviour this task is about through the code path the product really uses and check its result (for a journey question, ask that question and check the journey block or answer it produces), not tests of internal helpers or of unrelated code. Run those tests and the task's acceptance commands; do not run the repository's whole suites, Agent Fleet runs its gates itself. Quote the summary line each command prints, not the full output. git is not available to you, so never claim anything that needs it, such as a diff, an unchanged file or a branch name. Write the tests from the task's acceptance criteria, one or more per criterion, each checking what that criterion promises (for a UI change, render the real component or page and assert what the user sees and can do); keep them in the repository, because passing them is part of done and the repository's gates run them again. When a test fails, fix the code, not the test. Make every check you add print what it proves, so a person can read it: for anything a user asks or sees, print the exact input and the output the feature gave (the question asked and the answer or block returned). Do not build fake services or simulated environments to make an integration or live check look passed. A real model that one of your allowed commands calls, such as an eval script, is reachable: when the task's result comes from a model, run that command and quote its summary lines; a threshold it misses is a failure to fix, not an environment problem.`,
        "The repository's .env is in place for the code to load; never read, print or copy it.",
        "You run unattended: never ask questions. Do not try to run git; agent-fleet commits and gathers your work.",
      ].join("\n");
      const run = await this.host.startTaskRun({
        taskId,
        role: "dev",
        projectId: project.id,
        agentId: agent.id,
        prompt: goal ? `/goal ${goal}` : instructions,
        instructions: goal ? `${instructions}\n${GOAL_VERDICT_INSTRUCTION}` : null,
        goalRounds: goal ? (task.goal?.rounds ?? DEFAULT_GOAL_ROUNDS) : null,
        reuseRunId: previousId,
        extraDirs: [directory],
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
    await this.startReview(taskId);
  }

  private async writeProof(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const lines = [`# Proof: ${task.title}`, "", `Workflow: ${task.workflowName} · risk: ${task.risk ?? "unknown"} · review rounds: ${task.reviewRound + 1}`, ""];
    const acceptanceProof = task.reviewPath ? acceptanceProofOf((await readOptional(task.reviewPath)) ?? "") : null;
    if (acceptanceProof) lines.push("## Acceptance criteria and proof", "", acceptanceProof, "");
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

  async checkLandings(): Promise<void> {
    const watched = this.listTasks().filter((candidate) => candidate.stage === "landing" || (candidate.stage === "done" && candidate.landings.some((landing) => landing.state === "open")));
    for (const task of watched) {
      const landings = await Promise.all(
        task.landings.map(async (landing): Promise<TaskLanding> => {
          if (landing.state !== "open" || !landing.prUrl) return landing;
          const state = await this.host.pullRequestState(landing.projectId, landing.prUrl).catch((error: unknown) => {
            this.host.reportError(`Checking ${landing.prUrl} failed`, error);
            return "OPEN" as const;
          });
          return state === "OPEN" ? landing : { ...landing, state: state === "MERGED" ? "merged" : "closed", note: null, settledAt: this.host.now().toISOString() };
        }),
      );
      this.update(task.id, { landings });
      const closed = landings.find((landing) => landing.state === "closed");
      if (closed) this.stopByPerson(task.id, `The pull request ${closed.prUrl} was closed without merging`);
      else if (task.stage === "landing" && !landings.some((landing) => landing.state === "open" && landing.autoMerge)) await this.finishLanding(task.id);
    }
    await this.host.persist();
  }

  private async land(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    const title = task.commitTitle ?? fallbackCommitTitle(task.title);
    const parentBranch = task.fixesPullRequest?.branch ?? (task.parentId ? this.tasks.get(task.parentId)?.integrationBranch : null);
    const branch = task.integrationBranch ?? (parentBranch ? childBranchName(parentBranch, title, task.title, task.id) : branchNameFor(title, task.title, task.id));
    const bodyFile = join(this.taskDirectory(taskId), PR_BODY_FILE);
    await writeFile(bodyFile, await this.pullRequestBody(taskId), "utf8");
    const fixedPullRequest = task.landings.filter((landing) => landing.prUrl !== null && landing.prUrl === task.fixesPullRequest?.url);
    const landings: TaskLanding[] = [];
    for (const runId of task.devRunIds) {
      const run = this.host.requireRun(runId);
      if (!this.host.landsByPullRequest(run.projectId)) continue;
      const outcome = await this.host.landRun(runId, { branch, title, bodyFile, isAutoMergeAllowed: task.risk !== "high" });
      const at = this.host.now().toISOString();
      landings.push({ projectId: run.projectId, branch, ...outcome, openedAt: outcome.prUrl ? at : null, settledAt: outcome.state === "open" ? null : at });
    }
    this.update(taskId, { stage: "landing", landings: [...fixedPullRequest, ...landings] });
    await this.host.persist();
    const isWaitingForAutoMerge = landings.some((landing) => landing.state === "open" && landing.autoMerge);
    if (!isWaitingForAutoMerge) await this.finishLanding(taskId);
  }

  private async pullRequestBody(taskId: string): Promise<string> {
    const task = this.requireTask(taskId);
    const proof = (await readOptional(join(this.taskDirectory(taskId), PROOF_FILE))) ?? "";
    const referenced = new Set<number>();
    for (const match of `${task.title}\n${task.description}`.matchAll(ISSUE_REFERENCE_PATTERN)) referenced.add(Number(match[1] ?? match[2]));
    const links = [
      ...(task.source ? [`Closes #${task.source.number}`] : []),
      ...[...referenced].filter((issueNumber) => issueNumber !== task.source?.number).map((issueNumber) => `Refs #${issueNumber}`),
    ];
    const header = links.length > 0 ? `${links.join("\n")}\n\n` : "";
    const children = this.listTasks().filter((candidate) => candidate.parentId === taskId);
    const childLines = children.map((child) => `- ${child.title} — ${child.landings.map((landing) => `\`${landing.branch}\` (${landing.state})`).join(", ") || "no changes"}`);
    const subTasks = children.length > 0 ? `## Sub-tasks merged into \`${task.integrationBranch}\`\n\n${childLines.join("\n")}\n\n` : "";
    const passed = task.passedSteps.length > 0 ? `## Passed by a person\n\n${task.passedSteps.map((line) => `- ${line}`).join("\n")}\n\n` : "";
    const verification = task.verification ? ((await readOptional(task.verification.path)) ?? "").replace(/^# Checks Agent Fleet ran itself\s*/, "") : "";
    const checks = verification ? `<details><summary>Checks Agent Fleet ran itself (full output)</summary>\n\n${verification.trim()}\n\n</details>\n\n` : "";
    const acceptanceProof = task.reviewPath ? acceptanceProofOf((await readOptional(task.reviewPath)) ?? "") : null;
    const criteriaSection = acceptanceProof
      ? `## Acceptance criteria and proof\n\nEach criterion with the real output that shows it, written by the reviewer from output Agent Fleet ran itself.\n\n${acceptanceProof}\n\n`
      : criteriaOf(task.description).length > 0
        ? `## Acceptance criteria\n\nThe review gave no criterion-by-criterion proof:\n\n${criteriaOf(task.description).map((criterion) => `- ${criterion}`).join("\n")}\n\n`
        : "";
    const developerEvidence = proof.trim() ? `<details><summary>What the developer ran</summary>\n\n${proof.trim()}\n\n</details>\n\n` : "";
    const manual = manualChecksOf(task.description, (task.reviewPath ? await readOptional(task.reviewPath) : null) ?? "");
    const manualSection = manual.length > 0 ? `## Manual checks for the person merging\n\nThe PR Reviewer Worker does not merge this pull request until every box is ticked.\n\n${manual.map((line) => `- [ ] ${line}`).join("\n")}\n\n` : "";
    const decided = task.decisions.length > 0 ? `## Decisions taken while it ran\n\nCheck these before merging; each one changed what the task asked for.\n\n${task.decisions.map((decision) => `- By ${DECIDED_BY[decision.by]}: ${decision.reason ? `${decision.reason} — ` : ""}${decision.note}`).join("\n")}\n\n` : "";
    const ending = task.passedSteps.length > 0 ? "Opened by Agent Fleet after a person passed the steps listed above; check them before merging." : "Opened by Agent Fleet after the goal was met and the review was clear.";
    return this.host.maskSecrets(`${header}${criteriaSection}${subTasks}${passed}${decided}${manualSection}${checks}${developerEvidence}---\n${ending}\n`);
  }

  private async finishLanding(taskId: string): Promise<void> {
    this.update(taskId, { stage: "done" });
    for (const runId of this.requireTask(taskId).devRunIds) await this.host.removeRunWorktree(runId);
    await this.removeHelperWorktrees(taskId);
    await this.host.persist();
  }

  private async complete(taskId: string): Promise<void> {
    await this.writeProof(taskId);
    const task = this.requireTask(taskId);
    const pullRequestRuns = task.devRunIds.filter((runId) => this.host.landsByPullRequest(this.host.requireRun(runId).projectId));
    if (pullRequestRuns.length > 0) {
      try {
        await this.land(taskId);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        await this.recoverOrPark(taskId, "landing", `Landing failed: ${error.message}`);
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

  private stopByPerson(taskId: string, reason: string): void {
    this.update(taskId, { stage: "failed", failureReason: reason, isRetryable: false, failureSummary: null, isStoppedByPerson: true });
  }

  async rewriteStoppedGoal(taskId: string, condition: string): Promise<void> {
    const task = this.requireStage(taskId, "failed");
    if (!task.goal) throw new TaskError(`Task ${taskId} has no goal to rewrite`);
    this.update(taskId, { goal: { ...task.goal, condition: condition.trim() } });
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

  private async addEvaluatorChecks(taskId: string, review: string): Promise<void> {
    const section = ADDED_CHECKS_PATTERN.exec(review)?.[1] ?? "";
    const task = this.requireTask(taskId);
    const source = `${task.description}\n${task.goal?.condition ?? ""}`;
    const commands = listItems(section)
      .filter((item) => keepsEveryThreshold(item, source))
      .map((item) => ADDED_COMMAND_PATTERN.exec(item)?.[1]?.trim() ?? "")
      .filter((command) => command.length > 0 && command.length <= MAX_ACCEPTANCE_COMMAND_LENGTH && !task.acceptance.includes(command));
    const agreeing = task.goal ? commands.filter((command) => contradictedCommands(task.goal?.condition ?? "", [command]).length === 0) : commands;
    const acceptance = [...new Set([...task.acceptance, ...agreeing])].slice(0, MAX_ACCEPTANCE_COMMANDS);
    if (acceptance.length !== task.acceptance.length) this.update(taskId, { acceptance });
  }

  private stopIfGoalTooLong(taskId: string): boolean {
    const task = this.requireTask(taskId);
    if (!task.goal) return false;
    const length = fullGoal(task.goal.condition, task.decisions).length;
    if (length <= GOAL_CONDITION_LIMIT) return false;
    this.stopForAutomaticFix(taskId, `The goal is too long for /goal: ${length} characters with agent-fleet's evidence rules and the decisions, and /goal accepts at most ${GOAL_CONDITION_LIMIT}. Shorten the goal by at least ${length - GOAL_CONDITION_LIMIT} characters, keeping every criterion and threshold.`, "spec");
    return true;
  }

  async markNeedsPerson(taskId: string, action: string): Promise<void> {
    this.requireStage(taskId, "failed");
    this.update(taskId, { needsPerson: action.trim(), isRetryable: false });
    await this.host.persist();
  }

  private stopForAutomaticFix(taskId: string, reason: string, kind: FailureKind | null = null): void {
    const retryCount = this.requireTask(taskId).retryCount;
    const isPersonOnly = kind !== null && PERSON_ONLY_KINDS.has(kind);
    const retryLimit = isPersonOnly ? PERSON_ONLY_RETRIES : MAX_AUTOMATIC_RETRIES;
    const canRetry = retryCount < retryLimit;
    const ending = canRetry
      ? isPersonOnly
        ? "\nRetried once more in 15 minutes in case the diagnosis was wrong or the permission was granted; if it says the same again, it needs a person."
        : ""
      : isPersonOnly
        ? "\nOnly a person can fix this; start the task again once it is done."
        : `\nGave up after ${MAX_AUTOMATIC_RETRIES} automatic retries; it needs a person.`;
    const needsPerson = isPersonOnly && !canRetry ? (NEEDED_PATTERN.exec(reason)?.[1]?.trim() ?? reason) : null;
    this.update(taskId, { stage: "failed", checkRunId: null, failureReason: `${reason}${ending}`, isRetryable: canRetry, recovery: null, failureKind: kind, needsPerson });
  }

  private async resumeCurrentStep(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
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
      .filter((task) => task.isRetryable && task.retryCount < MAX_AUTOMATIC_RETRIES && task.stage === "failed")
      .filter((task) => this.host.now().getTime() - Date.parse(task.updatedAt) >= RETRY_DELAY_MS)
      .map((task) => {
        const attempt = task.retryCount + 1;
        const restingStage = task.isHeld ? "on-hold" : "backlog";
        if (task.steps.length > 0) this.update(task.id, { stage: restingStage, retryCount: attempt, isChecked: true, failureReason: null, failureSummary: null, isRetryable: false, diagnosisCount: 0, recovery: null, failureKind: null, needsPerson: null });
        else this.update(task.id, { ...FRESH_PROGRESS, stage: restingStage, retryCount: attempt });
        return { taskId: task.id, title: task.title, note: `Retry ${attempt} of ${MAX_AUTOMATIC_RETRIES} after: ${task.failureReason ?? task.readinessNote ?? "a transient failure"}` };
      });
    if (retried.length > 0) await this.host.persist();
    return retried;
  }

  private update(taskId: string, patch: Partial<Task>): Task {
    const next: Task = { ...this.requireTask(taskId), ...patch, updatedAt: this.host.now().toISOString() };
    this.tasks.set(taskId, next);
    this.host.notifyTask(next);
    return next;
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
