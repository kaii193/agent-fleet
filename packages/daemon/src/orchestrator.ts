import { existsSync, unwatchFile, watchFile } from "node:fs";
import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  AgentProfile,
  CreateTaskParams,
  CheckTaskParams,
  TaskCheckResult,
  StorageClearResult,
  StorageTarget,
  StorageUsage,
  PullRequestReview,
  WorkerActivity,
  UpdateReadiness,
  WorkerInfo,
  WorkerSettings,
  SweepPullRequest,
  SweepReport,
  SweepTaskNote,
  TaskCardNote,
  TaskClosure,
  TaskLanding,
  TaskStack,
  SweepStoppedRun,
  IssueSource,
  RepositorySettings,
  SetupConfirmation,
  SkillsReport,
  SkillSummary,
  TaskDraftParams,
  TaskRisk,
  TeamFileStatus,
  Workflow,
  RunMergeResult,
  RunRole,
  Task,
  TaskDocuments,
  DaemonInfo,
  DaemonNotification,
  Project,
  Run,
  RunEvent,
  Workspace,
  WorkspaceContext,
  WorktreeDeletionResult,
} from "@agent-fleet/shared";
import { DEFAULT_ANTI_STUCK, isExistingTestChange, isTaskMoving, readSuspectChange, withHeadChanges, type AntiStuckSettings, type TaskBudget } from "@agent-fleet/shared";
import { buildClaudeArgs } from "./claude-command.ts";
import type { GitClient } from "./git.ts";
import { describeRunActivity, describeRunEnd } from "./run-activity.ts";
import { describeRunLog } from "./developer-log.ts";
import { readGoalVerdict, type GoalVerdict } from "./goal-verdict.ts";
import type { RunContextFiles } from "./run-context.ts";
import { remainingBudgetUsd, RunCost } from "./run-cost.ts";
import type { RunLog } from "./run-log.ts";
import { bashRulesFor } from "./command-rules.ts";
import { readLinkedEnvValues, SecretMask } from "./secret-mask.ts";
import { TaskRescuer, type RescueWriter, type TaskRescuerHost } from "./task-rescuer.ts";
import { addRepoToWorkspace, buildWorkspace, findWorkspaceOfProject, workspaceContextPath } from "./workspaces.ts";
import { TaskCoordinator, type AcceptanceProbe, type EnvironmentCheck, type GateCheck, type TaskDraft, type TaskHost, type TaskRunSpec } from "./task-coordinator.ts";
import { IssuePoller, IssueSourceError, type GitHubIssue, type IssueReader } from "./issue-source.ts";
import { TaskError, type CheckEvidence, type LandingOutcome, type LandingRequest } from "./task-coordinator.ts";
import { isAncestor, LandingError, PullRequestRulesError, type LandingGit, type PullRequestState } from "./task-landing.ts";
import { runGit } from "./git.ts";
import { prepareRunWorktree, runWorktreePath, WorktreePrepError } from "./worktree-prep.ts";
import { classifyCheckFailure, describeComparisons, describeResult, firstMatchingLine, isCheckCommand, isFailure, passedWithoutTests, runCheck, runChecks, startDetached, UTF8_ENV, type CheckComparison, type CheckResult } from "./check-compare.ts";
import { checkName, fingerprintFailure, matchingPaths } from "./progress.ts";
import { filesNamedIn, isCommandAllowed, probeOutcomeOf } from "./handover-gate.ts";
import { updateFromBase } from "./base-update.ts";
import { isMeasured, isRunByAcceptance, suspectChangesOf } from "./suspect-changes.ts";
import { runProbeStep } from "./intake-stop.ts";
import { pruneSnapshots, restoreSnapshot, snapshotWorktree } from "./snapshot.ts";
import { RunWatchdog, type WatchdogTrip } from "./run-watchdog.ts";
import { computerBootedAt, isProcessAlive, killProcessTree, processStartedAt } from "./process-tree.ts";
import { endRunProcesses, RUN_ID_ENV, type EndedRunProcesses, type RunProcessEnder } from "./run-processes.ts";
import { activeMsOf, downtimeMs, remainingGoalRounds, replacementOf, resumePromptOf } from "./run-continuation.ts";
import { isVerdictOutdated, mayMergeByItself, reasonsWithoutVerdictOf, unprovenReasonsOf, LEGACY_TASK_GUIDE_PATH, TASK_GUIDE_PATH, type VerificationOutcome } from "./task-coordinator.ts";
import { lockLandingGit, RepoLock } from "./repo-lock.ts";
import { worktreeBranchName } from "./worktree-cleanup.ts";
import { hashText, readTeamFile, resolveTeamFile, serializeTeam, slugify, TeamFileError, writeTeamFile, type RiskWorkflows } from "./team-file.ts";
import { countActiveTasks, pickTasksToStart } from "./task-scheduler.ts";
import type { DependencyContext } from "./dependency-gate.ts";
import { personWaitingNote } from "./landing-note.ts";
import { StackKeeper, type MissingWork, type OpenLanding, type StackKeeperHost } from "./stack-keeper.ts";
import { findBlockedTasks, findWaitingTasks, hoursBetween, renderSweepReport, taskOutcomesOf } from "./task-sweep.ts";
import type { StorageFiles } from "./storage.ts";
import { isUsageLimitMessage, usageLimitResetAt } from "./usage-limit.ts";
import type { MessageUsage } from "./usage-reader.ts";
import { createDefaultTeam, TeamError, TeamRegistry, type AgentDraft, type SkillCatalog, type WorkflowDraft } from "./team.ts";
import { classifyRunOutcome, type ReportedResult } from "./run-outcome.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "./run-executor.ts";
import type { DaemonState, StateStore } from "./state-store.ts";
import type { GatherGit } from "./run-merge.ts";
import type { WorktreeLocation } from "./worktree-cleanup.ts";
import type { CardSummarizer, CardSummary, CardToSummarize, DescriptionSummarizer, DescriptionToSummarize, PlainSummarizer } from "./plain-summary.ts";
import { parseClosureReference, verifyClosureReference, type ClosureReferenceInput } from "./closure-reference.ts";
import { conflictFixText } from "./fix-task-text.ts";
import type { FixTaskWriter } from "./fix-task-writer.ts";
import { openBoxesOf, tickBoxes } from "./person-todo-body.ts";
import { fixTaskStandingOf } from "./fix-task-standing.ts";
import { PullRequestReviewer, type FixTaskSpec, type FollowUpTasks, type FollowUpTaskSpec, type HeadChangesRequest, type PullRequestReviewerHost, type PullRequestSource, type ReviewRunSpec } from "./pr-reviewer.ts";
import { isSameGoalFeedback } from "./goal-text.ts";
import { metadataProblems } from "./pr-metadata.ts";
import { BackgroundWork } from "./background-work.ts";
import { WorkHold } from "./work-hold.ts";

export interface AgentSettings {
  executable: string;
  allowedTools: readonly string[];
  maxTurns: number | null;
  maxBudgetUsd: number | null;
  model: string | null;
}

export interface SweepSettings {
  intervalMinutes: number;
  stuckMinutes: number;
  reportsDir: string;
}

export interface OrchestratorDependencies {
  store: Pick<StateStore, "load" | "save">;
  runLog: Pick<RunLog, "append" | "close" | "read">;
  git: GitClient;
  startRun: (input: StartClaudeRunInput) => ClaudeRunHandle;
  computeWorktreeDiff: (worktreePath: string, baseCommit: string) => Promise<string>;
  deleteWorktree: (location: WorktreeLocation, isUnmergedBranchConfirmed: boolean) => Promise<WorktreeDeletionResult>;
  gather: GatherGit;
  autoGather: boolean;
  issueReader: IssueReader;
  issuePollMinutes: number;
  prepareWorktree: typeof prepareRunWorktree;
  schedulerIntervalMs: number;
  sweep: SweepSettings;
  storage: StorageFiles;
  landingGit: LandingGit;
  contextFiles: RunContextFiles;
  skills: SkillCatalog;
  skillsReport?: SkillsReport | null;
  tasksRoot: string;
  agent: AgentSettings;
  maxConcurrentRuns: number;
  notify: (notification: DaemonNotification) => void;
  reportError: (message: string, error: unknown) => void;
  now: () => Date;
  createId: () => string;
  summarizePlainly?: PlainSummarizer;
  summarizeDescription?: DescriptionSummarizer;
  summarizeCard?: CardSummarizer;
  // How long to wait before re-running a check that failed for a passing reason, and how often to
  // poll a service a "Ready when" start command is bringing up (phase 3).
  checkRetryDelaysMs?: readonly number[];
  readyPollMs?: number;
  // How often the guard looks at running developers (watchdog, silent runs) and at tasks waiting to
  // be tried again. It runs whether or not the sweep is on. 0 turns it off (tests drive it).
  guardIntervalMs?: number;
  // Restart safety: when the agent process a run recorded was started, to tell it from a process
  // that only reuses its number; and how to end it.
  processStartedAt?: (pid: number) => Promise<Date | null>;
  killProcessTree?: (pid: number) => Promise<void>;
  isProcessAlive?: (pid: number) => boolean;
  bootedAt?: () => Date;
  endRunProcesses?: RunProcessEnder;
  writeFixTask?: FixTaskWriter;
  rescueTask?: RescueWriter;
  pullRequests?: PullRequestReviewSettings;
}

export interface PullRequestReviewSettings {
  source: PullRequestSource;
  intervalMinutes: number;
  dataDir: string;
}

export class OrchestratorError extends Error {
  override name = "OrchestratorError";
}

interface ProbeStart {
  findRef: () => Promise<string>;
  prepare: (worktreePath: string) => Promise<void>;
}

function fixedPullRequestOf({ url, branch, mergeBase, previousHead }: FixTaskSpec): NonNullable<Task["fixesPullRequest"]> {
  return { url, branch, mergeBase, previousHead: previousHead ?? null };
}

function followUpDraftOf({ projectId, title, description, targetBranch }: FollowUpTaskSpec): TaskDraft & { homeProjectId: string } {
  return { homeProjectId: projectId, title, description, goal: null, mode: { kind: "auto" }, priority: "P2", risk: null, dependsOn: [], targetBranch, parentId: null, integrationBranch: null };
}

function changesMeasuredFile({ acceptance }: Task, line: string): boolean {
  return isRunByAcceptance(readSuspectChange(line)?.path ?? "", acceptance.flatMap(filesNamedIn));
}

interface ActiveRun {
  handle: ClaudeRunHandle | null;
  isStopRequested: boolean;
  reportedResult: ReportedResult | null;
  isGoalArmed: boolean;
  goalVerdict: GoalVerdict | null;
  lastEventAt: number;
  quietUntil: number;
  stopReason: string | null;
  usageLimitResetAt: Date | null;
  isGoalRepeated?: boolean;
  watchdog?: RunWatchdog | null;
  watchdogTrip?: WatchdogTrip | null;
  watchdogNoted?: Set<string>;
  isResumed: boolean;
  hasSessionStarted: boolean;
  cost: RunCost;
}

const MAX_QUIET_WAIT_MS = 60 * 60_000;
const WAKE_UP_GRACE_MS = 5 * 60_000;
const BACKGROUND_COMMAND_PATTERN = /^Command running in background\b/;
const WAKE_UP_DELAY_PATTERN = /"delaySeconds"\s*:\s*(\d+)/;

function quietWaitMsOf(event: RunEvent): number {
  if (event.kind === "tool-result" && !event.isError && BACKGROUND_COMMAND_PATTERN.test(event.summary)) return MAX_QUIET_WAIT_MS;
  if (event.kind !== "tool-call" || event.toolName !== "ScheduleWakeup") return 0;
  const seconds = Number(WAKE_UP_DELAY_PATTERN.exec(event.inputSummary)?.[1] ?? 0);
  return Math.min(seconds * 1000 + WAKE_UP_GRACE_MS, MAX_QUIET_WAIT_MS);
}

const MAX_PROMPT_LENGTH = 20_000;
const MERGE_SUMMARY_LENGTH = 60;

const INTERRUPTED_REASON = "The daemon stopped while this run was active";
const GATHER_LOST_REASON = "The daemon restarted before this run was gathered; gather it again or resolve it yourself";
const SHORT_ID_LENGTH = 8;
const RESOLVER_EXPLANATION_LENGTH = 400;
const READ_TOOLS = ["Read", "Glob", "Grep"] as const;
const MS_PER_MINUTE = 60_000;
const DEFAULT_GUARD_INTERVAL_MS = 60_000;
const SLEEP_GAP_BEATS = 4;
const SLEEP_GAP_MIN_MS = 3 * 60_000;
const SNAPSHOT_PRUNE_INTERVAL_MS = 60 * 60_000;
// Another data folder may use the same repository: snapshots of a task this daemon does not know are
// left alone until they are old.
const UNKNOWN_SNAPSHOT_AGE_MS = 7 * 24 * 60 * 60_000;
// A process started this close to when the run spawned its agent is that agent; a process whose
// start cannot be read is never ended.
const ORPHAN_START_TOLERANCE_MS = 10_000;
const BOOT_TIME_TOLERANCE_MS = 60_000;
const ORPHAN_RETRY_MS = 25_000;
const ORPHAN_EXIT_CHECKS = 20;
const MIN_LAST_SEEN_GAP_MS = 30_000;
const STOP_SETTLE_ATTEMPTS = 20;
const STOP_SETTLE_INTERVAL_MS = 250;

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
const MS_PER_HOUR = 3_600_000;
const WAITING_FOR_PERSON_LIMIT_MS = 2 * MS_PER_HOUR;
const STALE_PULL_REQUEST_HOURS = 24;
const MIN_CONCURRENT_RUNS = 1;
const MAX_CONCURRENT_RUNS = 16;
const FINISHED_TASK_STAGES: ReadonlySet<Task["stage"]> = new Set(["done", "failed", "rejected", "not-needed"]);
const DELETABLE_TASK_STAGES: ReadonlySet<Task["stage"]> = new Set(["on-hold", "backlog", "needs-input", "done", "failed", "rejected", "not-needed"]);
const DEFAULT_REVIEW_ROUNDS = 20;
const DEFAULT_CHECK_RETRY_DELAYS_MS: readonly number[] = [30_000, 60_000, 120_000];
const DEFAULT_READY_POLL_MS = 3000;
const DEFAULT_TARGET_BRANCH = "main";
const ENV_FILE = ".env";
const SHELL_COMMAND_PATTERN = /"command":"((?:[^"\\]|\\.)*)/;
const TEAM_FILE_POLL_MS = 2000;
const DEFAULT_RISK_WORKFLOW_IDS: Record<TaskRisk, string> = { low: "quick", medium: "standard", high: "high-risk" };
const MAX_TASK_TITLE_LENGTH = 200;
const MAX_ISSUE_BODY_LENGTH = 19_000;
const GOAL_ROUND_CAP_ENV = "CLAUDE_CODE_STOP_HOOK_BLOCK_CAP";
const GOAL_ARMED_PREFIX = "Goal set:";
const GOAL_NOT_ARMED_FEEDBACK = "The /goal loop never started, so nothing checked the goal";
const GOAL_NO_VERDICT_FEEDBACK = "The developer stopped without reporting whether the goal was met";
const ROLE_MODELS: Partial<Record<RunRole, string>> = { diagnose: "opus" };
const PR_REVIEWER_ID = "pr-reviewer";
const TASK_RESCUER_ID = "task-rescuer";
const DEFAULT_WORKER_INTERVAL_MINUTES = 5;
const DEFAULT_PARALLEL_REVIEWS = 3;
const ROLE_TOOLS: Partial<Record<RunRole, readonly string[]>> = {
  supervise: [...READ_TOOLS, "Skill"],
  plan: [...READ_TOOLS, "Edit", "Write", "Skill"],
  dev: [...READ_TOOLS, "Edit", "Write", "Skill"],
  review: [...READ_TOOLS, "Edit", "Write", "Skill"],
  diagnose: [...READ_TOOLS, "Write", "Skill"],
  "pr-review": [...READ_TOOLS, "Write", "Skill"],
};

function summarizeForCommit(prompt: string): string {
  const firstLine = prompt.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
  return firstLine.length <= MERGE_SUMMARY_LENGTH ? firstLine : `${firstLine.slice(0, MERGE_SUMMARY_LENGTH)}…`;
}

function shortId(id: string): string {
  return id.slice(0, SHORT_ID_LENGTH);
}

function worktreeKeyOf({ projectId, worktreeName }: Run): string {
  return `${projectId}/${worktreeName}`;
}

function branchStampFrom(moment: Date): string {
  return moment.toISOString().slice(0, 16).replace(/[-:]/g, "").replace("T", "-");
}

function buildResolverPrompt(original: Run, conflictedFiles: readonly string[], gatherBranch: string): string {
  return [
    `You are resolving git merge conflicts so that agent run ${shortId(original.id)} can join the gather branch ${gatherBranch}.`,
    "This worktree starts from the tip of that branch, which already holds work from runs that finished earlier. That earlier work must stay intact.",
    `Git stopped with conflicts in: ${conflictedFiles.join(", ")}.`,
    "",
    "The incoming run's task was:",
    original.prompt,
    "",
    "Do this:",
    "1. Open each conflicted file and find every block between <<<<<<< and >>>>>>>.",
    "2. Combine both sides so the earlier work and the incoming task both still hold. If they truly contradict, keep the earlier behaviour and fit the incoming change around it.",
    "3. Remove every conflict marker line (<<<<<<<, =======, >>>>>>>). Change nothing outside the conflicted regions unless both sides need it to work together.",
    "4. Do not try to run git; agent-fleet commits your result when you finish.",
    "Finish with two or three lines saying what you combined.",
  ].join("\n");
}

function createRunRecord(fields: Pick<Run, "id" | "projectId" | "prompt" | "worktreeName" | "createdAt"> & Partial<Run>): Run {
  return {
    status: "queued",
    startedAt: null,
    finishedAt: null,
    sessionId: null,
    worktreePath: null,
    baseCommit: null,
    totalCostUsd: null,
    permissionDenialCount: 0,
    failureReason: null,
    lastActivity: null,
    mergedInto: null,
    mergeState: null,
    mergeNote: null,
    resolvesRunId: null,
    taskId: null,
    agentId: null,
    instructions: null,
    goalRounds: null,
    goalOutcome: null,
    goalFeedbackCount: 0,
    goalFeedback: null,
    role: fields.resolvesRunId ? "resolve" : "adhoc",
    extraDirs: [],
    ...fields,
  };
}

function describeFailedResume(exit: ClaudeRunExit): string {
  if (exit.outcome === "spawn-failed") return exit.message;
  return exit.stderrTail.trim().split("\n").at(-1)?.trim() || `claude exited with code ${exit.exitCode}`;
}

function isSameRepoPath(left: string, right: string): boolean {
  const normalize = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return normalize(left) === normalize(right);
}

async function readTaskGuide(repoPath: string): Promise<string | null> {
  for (const path of [TASK_GUIDE_PATH, LEGACY_TASK_GUIDE_PATH]) {
    try {
      return await readFile(join(repoPath, path), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
  }
  return null;
}

export class RunOrchestrator {
  private readonly deps: OrchestratorDependencies;
  private readonly projects: Project[];
  private readonly runs: Map<string, Run>;
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly guardStops: SweepStoppedRun[] = [];
  private readonly guardRetries: SweepTaskNote[] = [];
  private guardInFlight: Promise<void> | null = null;
  private lastBeatAt = 0;
  private lastPruneAt = 0;
  private lastSeenSavedAt = 0;
  private readonly unstoppedRuns = new Map<string, string>();
  private lastOrphanTryAt = 0;
  private readonly mergeQueueByRepo = new Map<string, Promise<unknown>>();
  private readonly pendingResolutions = new Map<string, () => void>();
  private workspaces: Workspace[];
  private readonly taskCoordinator: TaskCoordinator;
  private readonly stackKeeper: StackKeeper;
  private readonly team: TeamRegistry;
  private readonly issuePoller: IssuePoller;
  private teamFile: TeamFileStatus = { path: null, loadedAt: null, error: null };
  private teamFileHash: string | null = null;
  private repositorySettings = new Map<string, RepositorySettings>();
  private readonly secrets = new SecretMask();
  private riskWorkflows: RiskWorkflows = {};
  private pumping: Promise<void> = Promise.resolve();
  private readonly pulling = new Set<string>();
  private readonly background = new BackgroundWork();
  private readonly workHold = new WorkHold(() => this.pumpTasks());
  private isShuttingDown = false;
  private latestSweep: SweepReport | null = null;
  private maxConcurrentRunsOverride: number | null = null;
  private pausedUntil: Date | null = null;
  private sweepInFlight: Promise<SweepReport> | null = null;
  private readonly pullRequestReviewer: PullRequestReviewer | null;
  private readonly confirmingSetup = new Map<string, Promise<unknown>>();
  private setupConfirmations: SetupConfirmation[] = [];
  private readonly workerSettings = new Map<string, WorkerSettings>();
  private pullRequestTimer: ReturnType<typeof setInterval> | null = null;
  private readonly taskRescuer: TaskRescuer | null;
  private taskRescueTimer: ReturnType<typeof setInterval> | null = null;

  private constructor(deps: OrchestratorDependencies, state: DaemonState) {
    this.deps = deps;
    this.workspaces = [...state.workspaces];
    this.projects = [...state.projects];
    this.runs = new Map(state.runs.map((run) => [run.id, run]));
    const hasNoTeam = state.agents.length === 0 && state.workflows.length === 0;
    this.team = new TeamRegistry(hasNoTeam ? createDefaultTeam() : state, deps.skills, deps.createId);
    this.teamFile = { path: state.teamFile, loadedAt: null, error: null };
    this.repositorySettings = new Map(state.repositorySettings.map((settings) => [settings.projectId, settings]));
    this.maxConcurrentRunsOverride = state.maxConcurrentRuns ?? null;
    this.pausedUntil = state.pausedUntil ? new Date(state.pausedUntil) : null;
    this.taskCoordinator = new TaskCoordinator(this.createTaskHost(), deps.tasksRoot, state.tasks);
    this.stackKeeper = new StackKeeper(this.createStackKeeperHost(), deps.landingGit);
    this.issuePoller = new IssuePoller(state.issueSources, deps.issueReader, {
      repoPathOf: (projectId) => this.requireProject(projectId).repoPath,
      hasTaskForIssue: (projectId, issueNumber) =>
        this.taskCoordinator.listTasks().some((task) => task.homeProjectId === projectId && task.source?.number === issueNumber),
      createTaskFromIssue: (source, issue) => this.createTaskFromIssue(source, issue),
      persist: () => this.persist(),
      reportError: (message, error) => this.deps.reportError(message, error),
      now: () => this.deps.now(),
    });
    this.pullRequestReviewer = deps.pullRequests ? new PullRequestReviewer(this.createPullRequestReviewerHost(), deps.pullRequests.source, deps.pullRequests.dataDir) : null;
    this.setupConfirmations = [...(state.setupConfirmations ?? [])];
    for (const settings of state.workerSettings ?? []) this.workerSettings.set(settings.id, settings);
    this.taskRescuer = deps.rescueTask ? new TaskRescuer(this.createTaskRescuerHost(), deps.rescueTask, dirname(deps.tasksRoot)) : null;
    if (this.taskRescuer && !this.workerSettings.has(TASK_RESCUER_ID)) {
      this.workerSettings.set(TASK_RESCUER_ID, { id: TASK_RESCUER_ID, isEnabled: true, mode: "merge", projectIds: [], intervalMinutes: DEFAULT_WORKER_INTERVAL_MINUTES, agentId: null, maxParallelReviews: 1 });
    }
    if (deps.pullRequests && !this.workerSettings.has(PR_REVIEWER_ID)) {
      const intervalMinutes = deps.pullRequests.intervalMinutes;
      this.workerSettings.set(PR_REVIEWER_ID, {
        id: PR_REVIEWER_ID,
        isEnabled: intervalMinutes > 0,
        mode: "shadow",
        projectIds: this.projects.map((project) => project.id),
        intervalMinutes: intervalMinutes > 0 ? intervalMinutes : DEFAULT_WORKER_INTERVAL_MINUTES,
        agentId: null,
        maxParallelReviews: DEFAULT_PARALLEL_REVIEWS,
      });
    }
  }

  private taskRescuerSettings(): WorkerSettings | null {
    return this.workerSettings.get(TASK_RESCUER_ID) ?? null;
  }

  private scheduleTaskRescues(): void {
    if (this.taskRescueTimer) clearInterval(this.taskRescueTimer);
    this.taskRescueTimer = null;
    const settings = this.taskRescuerSettings();
    const rescuer = this.taskRescuer;
    if (!rescuer || !settings?.isEnabled) return;
    const pollRescues = async () => {
      if (this.isNewWorkBlocked()) return;
      await this.background.track(rescuer.poll()).catch((error: unknown) => this.deps.reportError("Rescuing stopped tasks failed", error));
    };
    this.taskRescueTimer = setInterval(pollRescues, settings.intervalMinutes * MS_PER_MINUTE);
    this.taskRescueTimer.unref();
    void pollRescues();
  }

  private createTaskRescuerHost(): TaskRescuerHost {
    return {
      listTasks: () => this.taskCoordinator.listTasks(),
      documentsOf: (taskId) => this.taskCoordinator.getDocuments(taskId),
      developerCommandsOf: (projectId) => this.team.developerFor(projectId)?.commandAllowlist ?? [],
      taskGuideOf: (projectId) => readTaskGuide(this.requireProject(projectId).repoPath),
      developerLogOf: (taskId) => this.developerLogOf(taskId),
      rewriteGoal: (taskId, condition) => this.taskCoordinator.rewriteStoppedGoal(taskId, condition),
      rewriteAcceptance: (taskId, commands) => this.taskCoordinator.rewriteStoppedAcceptance(taskId, commands),
      addDecision: (taskId, note, reason) => this.taskCoordinator.addDecision(taskId, "rescue-worker", note, reason),
      resume: async (taskId) => {
        await this.startTasks([taskId]);
      },
      landUnfinished: (taskId, reason) => this.taskCoordinator.landUnfinished(taskId, reason),
      addPersonTodo: (taskId, todo) => this.taskCoordinator.addPersonTodo(taskId, todo),
      noteRescue: (taskId, note) => this.taskCoordinator.noteRescue(taskId, note),
      giveUpRescue: (taskId, mark) => this.taskCoordinator.giveUpRescue(taskId, mark),
      summarizeStop: async (task, reason) => (this.deps.summarizePlainly ? this.deps.summarizePlainly({ title: task.title, needsPerson: true, report: reason }) : null),
      isActing: () => this.taskRescuerSettings()?.mode === "merge",
      now: () => this.deps.now(),
      reportError: (message, error) => this.deps.reportError(message, error),
    };
  }

  private describeTaskRescuer(settings: WorkerSettings): WorkerInfo | null {
    if (!this.taskRescuer) return null;
    return {
      ...settings,
      projectIds: [],
      agentId: null,
      kind: "tasks",
      name: "Task Rescue Worker",
      team: "Workers",
      description:
        settings.mode === "merge"
          ? "Looks at tasks that stopped on their own. When the goal asks for proof the developer can never give, it rewrites how the goal is proven (never the acceptance criteria or a threshold) and resumes the task. What only a person can do is listed for the person merging. Tasks a person stopped are left alone. After three rescues it opens the work done so far as a pull request; a task with no work to open, one it cannot help, or one it failed on three times goes to 'Rescue gave up' in Needs you, with the root cause and what to decide."
          : "Looks at tasks that stopped on their own and says what it would do: rewrite how the goal is proven and resume, resume as it is, or hand it to a person. Shadow mode: it changes nothing.",
      lastCheckedAt: this.taskRescuer.lastCheckedAt(),
      activeReviews: [],
      isRunning: this.taskRescuer.isPolling(),
    };
  }

  private pullRequestReviewerSettings(): WorkerSettings | null {
    return this.workerSettings.get(PR_REVIEWER_ID) ?? null;
  }

  private schedulePullRequestReviews(): void {
    if (this.pullRequestTimer) clearInterval(this.pullRequestTimer);
    this.pullRequestTimer = null;
    const settings = this.pullRequestReviewerSettings();
    const reviewer = this.pullRequestReviewer;
    if (!reviewer || !settings?.isEnabled) return;
    const pollReviews = async () => {
      if (this.isNewWorkBlocked()) return;
      await this.background.track(reviewer.poll()).catch((error: unknown) => this.deps.reportError("Reviewing pull requests failed", error));
    };
    this.pullRequestTimer = setInterval(pollReviews, settings.intervalMinutes * MS_PER_MINUTE);
    this.pullRequestTimer.unref();
    void pollReviews();
  }

  listWorkers(): WorkerInfo[] {
    const rescuerSettings = this.taskRescuerSettings();
    const rescuer = rescuerSettings ? this.describeTaskRescuer(rescuerSettings) : null;
    return [...this.listPullRequestWorkers(), ...(rescuer ? [rescuer] : [])];
  }

  private listPullRequestWorkers(): WorkerInfo[] {
    const settings = this.pullRequestReviewerSettings();
    if (!this.pullRequestReviewer || !settings) return [];
    const knownProjects = new Set(this.projects.map((project) => project.id));
    return [
      {
        ...settings,
        projectIds: settings.projectIds.filter((projectId) => knownProjects.has(projectId)),
        agentId: this.pullRequestReviewAgentId(),
        kind: "pull-requests",
        name: "PR Reviewer Worker",
        team: "Workers",
        description:
          settings.mode === "merge"
            ? "Checks your open pull requests, reviews each new commit once, and squash-merges the ones whose CI passed (or that have no CI) and whose review is clear. Pull requests touching deploy/, CI config, migrations, contracts, auth or payments wait for you. It never comments, labels or deletes branches."
            : "Checks your open pull requests, reviews each new commit once and says whether it would squash-merge, block, or hand it to you. Shadow mode: it never merges, comments or labels.",
        lastCheckedAt: this.pullRequestReviewer.lastCheckedAt(),
        activeReviews: this.pullRequestReviewer.activeReviews(),
        isRunning: this.pullRequestReviewer.isPolling() || this.pullRequestReviewer.activeReviews().length >= settings.maxParallelReviews,
      },
    ];
  }

  async runWorkerNow(id: string): Promise<WorkerInfo[]> {
    if (id === TASK_RESCUER_ID && this.taskRescuer) await this.background.track(this.taskRescuer.poll());
    else if (id === PR_REVIEWER_ID && this.pullRequestReviewer) await this.background.track(this.pullRequestReviewer.poll());
    else throw new OrchestratorError(`Unknown worker ${id}`);
    return this.listWorkers();
  }

  listWorkerActivity(id: string): WorkerActivity[] {
    if (id === TASK_RESCUER_ID && this.taskRescuer) return this.taskRescuer.listActivity();
    if (id !== PR_REVIEWER_ID || !this.pullRequestReviewer) throw new OrchestratorError(`Unknown worker ${id}`);
    return this.pullRequestReviewer.listActivity();
  }

  async saveWorkerSettings(settings: WorkerSettings): Promise<WorkerInfo> {
    if (settings.id === TASK_RESCUER_ID && this.taskRescuer) {
      this.workerSettings.set(settings.id, { ...settings, projectIds: [], agentId: null });
      await this.persist();
      this.scheduleTaskRescues();
      const saved = this.listWorkers().find((worker) => worker.id === settings.id);
      if (!saved) throw new OrchestratorError(`Worker ${settings.id} disappeared after saving`);
      return saved;
    }
    if (settings.id !== PR_REVIEWER_ID || !this.pullRequestReviewer) throw new OrchestratorError(`Unknown worker ${settings.id}`);
    for (const projectId of settings.projectIds) this.requireProject(projectId);
    if (settings.agentId) {
      const agent = this.team.listAgents().find((candidate) => candidate.id === settings.agentId);
      if (!agent) throw new OrchestratorError(`Unknown agent ${settings.agentId}`);
      if (agent.role !== "review") throw new OrchestratorError(`${agent.name} is a ${agent.role} agent; the PR Reviewer Worker needs a review agent`);
    }
    this.workerSettings.set(settings.id, { ...settings, projectIds: [...new Set(settings.projectIds)] });
    await this.persist();
    this.schedulePullRequestReviews();
    const saved = this.listWorkers().find((worker) => worker.id === settings.id);
    if (!saved) throw new OrchestratorError(`Worker ${settings.id} disappeared after saving`);
    return saved;
  }

  private createPullRequestReviewerHost(): PullRequestReviewerHost {
    return {
      repositories: () => {
        const chosen = new Set(this.pullRequestReviewerSettings()?.projectIds ?? []);
        return this.projects.filter((project) => chosen.has(project.id)).map((project) => ({ projectId: project.id, name: basename(project.repoPath), repoPath: project.repoPath }));
      },
      startReviewRun: (spec) => this.startPullRequestReviewRun(spec),
      findRun: (runId) => this.runs.get(runId),
      removeRunWorktree: (runId) => this.removeRunWorktree(runId),
      isEnabled: () => this.pullRequestReviewerSettings()?.isEnabled ?? false,
      isMergeEnabled: () => this.pullRequestReviewerSettings()?.mode === "merge",
      testAccountsOf: (projectId) => this.repositorySettings.get(projectId)?.testAccounts ?? [],
      fixTasksOf: (url) => this.taskCoordinator.listTasks().filter((task) => task.fixesPullRequest?.url === url),
      fixTaskStandingOf: (projectId, taskId) => fixTaskStandingOf({ taskId, task: this.findTask(taskId), rescuerActs: this.rescuerActsOn(projectId) }),
      verificationOfPullRequest: (url) => {
        const task = this.taskOpening(url);
        return task ? unprovenReasonsOf(task) : null;
      },
      outdatedVerdictReasonsOf: (url, headSha) => {
        const task = this.taskOpening(url);
        if (!task || !isVerdictOutdated(task, url, headSha, isTaskMoving(task, this.rescuerActsOn(this.projectOfPullRequest(url).id)))) return null;
        return reasonsWithoutVerdictOf(task);
      },
      readHeadChanges: (request) => this.readHeadChanges(request),
      suspectChangesOf: (url, atHead) => {
        const task = this.taskOpening(url);
        const lines = withHeadChanges(task ? this.suspectChangesHeldBy(task, url) : [], atHead, this.projectOfPullRequest(url).name);
        return { lines, mayAgentConfirm: task !== undefined && lines.every((line) => isExistingTestChange(line) && !changesMeasuredFile(task, line)) };
      },
      updateBase: async (request) => {
        const { repoPath } = this.requireProject(request.projectId);
        const result = await updateFromBase(request, { repoPath, landingGit: this.deps.landingGit, withWorktree: (name, ref, work) => this.withTemporaryWorktree(request.projectId, name, ref, work) });
        if (result.outcome === "pushed") await this.taskCoordinator.recordBaseUpdate(request.url, { previousHead: request.headSha, head: result.head });
        return result;
      },
      rewriteFixTask: async (taskId, spec) => {
        // The problem may be another one now: a conflict needs the base branch in the worktree, failing CI does not.
        await this.taskCoordinator.updateTask(taskId, this.fixTaskDraftOf(spec), fixedPullRequestOf(spec));
        this.fillDescriptionSummaries();
        this.pumpTasks();
      },
      closeRefusedFixTask: (taskId, reason) => this.taskCoordinator.closeRefusedFixTask(taskId, reason),
      bodyRead: async (url, body) => {
        if (this.taskCoordinator.applyPullRequestBody(url, body)) await this.persist();
      },
      waitsForPullRequest: (url) => this.pullRequestToMergeBefore(url),
      createFixTask: (spec) => this.createPullRequestFixTask(spec),
      writeFixTask: async (context) => (this.deps.writeFixTask ? this.deps.writeFixTask(context) : null),
      developerCommandsOf: (projectId) => this.developerCommandsOf(projectId),
      checkCommandsOf: (projectId) => this.checkCommandsOf(projectId),
      filesOnBranch: (projectId, branch) => this.filesOnBranch(projectId, branch),
      fixTaskGaps: (spec) => this.taskCoordinator.gapsOfDraft(this.fixTaskDraftOf(spec), fixedPullRequestOf(spec)),
      followUpTasks: this.createFollowUpTasks(),
      maxParallelReviews: () => this.pullRequestReviewerSettings()?.maxParallelReviews ?? 1,
      notify: (reviews) => this.deps.notify({ notification: "pull-request-reviews-updated", reviews }),
      reportError: (message, error) => this.deps.reportError(message, error),
      now: () => this.deps.now(),
    };
  }

  // The task that opened the pull request, not one that fixes it.
  private taskOpening(url: string): Task | undefined {
    const tasks = this.taskCoordinator.listTasks().filter((candidate) => candidate.landings.some((landing) => landing.prUrl === url));
    return tasks.find((candidate) => candidate.fixesPullRequest?.url !== url) ?? tasks.at(0);
  }

  // What the task recorded, without the files another pull request of the same task holds: the agent
  // review of this one never sees them.
  private suspectChangesHeldBy(task: Task, url: string): string[] {
    const others = task.landings.filter((landing) => landing.prUrl !== null && landing.prUrl !== url).map((landing) => this.requireProject(landing.projectId).name);
    const own = task.landings.filter((landing) => landing.prUrl === url).map((landing) => this.requireProject(landing.projectId).name);
    return (task.suspectChanges ?? []).filter((line) => {
      const repository = readSuspectChange(line)?.repository ?? "";
      return own.includes(repository) || !others.includes(repository);
    });
  }

  // The whole change of the pull request at this commit, whoever pushed it: a fix task lands on its
  // branch, so what the task that opened it recorded is not all of it.
  private async readHeadChanges({ projectId, url, baseRef, headSha }: HeadChangesRequest): Promise<string[]> {
    const project = this.requireProject(projectId);
    const task = this.taskOpening(url);
    const base = await this.deps.landingGit.fetchTarget(project.repoPath, baseRef);
    const diff = await runGit(["diff", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", `${base}...${headSha}`], project.repoPath);
    return suspectChangesOf(diff, project.name, task?.homeProjectId === projectId ? task.acceptance.flatMap(filesNamedIn) : []);
  }

  private createFollowUpTasks(): FollowUpTasks {
    return {
      exists: (taskId) => this.findTask(taskId) !== undefined,
      gapsOf: (spec) => this.taskCoordinator.gapsOfDraft(followUpDraftOf(spec), null),
      ensure: (spec) => this.ensureFollowUpTask(spec),
      removeUnstarted: async (url) => {
        for (const task of this.unstartedFollowUps().filter((candidate) => candidate.followsPullRequest === url)) await this.deleteTask(task.id);
      },
    };
  }

  private unstartedFollowUps(): Task[] {
    return this.taskCoordinator.listTasks().filter((task) => task.followsPullRequest && task.stage === "on-hold" && !task.isChecked && task.checkRunId === null);
  }

  // One task per pull request: it is found again by the link it carries, also after a restart
  // between making it and merging.
  private async ensureFollowUpTask(spec: FollowUpTaskSpec): Promise<Task> {
    this.assertTargetBranchAllowed(spec.projectId, spec.targetBranch);
    const existing = this.taskCoordinator.listTasks().find((task) => task.followsPullRequest === spec.url);
    if (existing?.description === spec.description.trim()) return existing;
    if (existing) {
      if (!this.unstartedFollowUps().some((task) => task.id === existing.id)) throw new OrchestratorError(`task ${shortId(existing.id)} "${existing.title}" đã được sửa hoặc đã chạy với danh sách lỗi cũ; xoá task đó để Agent Fleet tạo lại`);
      await this.deleteTask(existing.id);
    }
    return this.taskCoordinator.createTask({ ...followUpDraftOf(spec), source: null, hold: true, isCheckedLater: true, followsPullRequest: spec.url });
  }

  private pullRequestReviewAgentId(): string | null {
    const agents = this.team.listAgents();
    const chosen = this.pullRequestReviewerSettings()?.agentId;
    const chosenAgent = chosen ? agents.find((agent) => agent.id === chosen && agent.role === "review") : undefined;
    return (chosenAgent ?? agents.find((agent) => agent.id === "reviewer") ?? agents.find((agent) => agent.role === "review"))?.id ?? null;
  }

  private developerCommandsOf(projectId: string): string[] {
    return this.team.developerFor(projectId)?.commandAllowlist ?? [];
  }

  private checkCommandsOf(projectId: string): string[] {
    const allowed = this.developerCommandsOf(projectId);
    const gates = this.gatesOf(projectId).filter((command) => isCommandAllowed(command, allowed));
    return [...new Set([...gates, ...allowed.filter((command) => isCheckCommand(command) && !command.endsWith("/"))])];
  }

  private async filesOnBranch(projectId: string, branch: string): Promise<string[]> {
    const { repoPath } = this.requireProject(projectId);
    try {
      const listed = await runGit(["ls-tree", "-r", "--name-only", "-z", await this.deps.landingGit.fetchTarget(repoPath, branch)], repoPath);
      return listed.split("\0").filter(Boolean);
    } catch (error) {
      this.deps.reportError(`Could not list the files of ${branch}`, error);
      return [];
    }
  }

  private noteFixTaskChange(fixed: Task["fixesPullRequest"]): void {
    if (!fixed || !this.pullRequestReviewer) return;
    this.background.track(this.pullRequestReviewer.fixTaskChanged(fixed.url)).catch((error: unknown) => this.deps.reportError(`Could not update the pull request ${fixed.url} after its fix task changed`, error));
  }

  private async mergeBaseForConflictTask(run: Run, repoPath: string): Promise<void> {
    const fixed = this.findTask(run.taskId)?.fixesPullRequest;
    if (!fixed || run.role !== "dev") return;
    await this.mergeBaseInto(runWorktreePath(repoPath, run.worktreeName), repoPath, fixed);
  }

  private async mergeBaseInto(worktreePath: string, repoPath: string, { mergeBase, previousHead }: NonNullable<Task["fixesPullRequest"]>): Promise<void> {
    if (!mergeBase) return;
    const message = `Merge ${mergeBase} into the pull request branch to resolve conflicts`;
    const commit = previousHead ? await this.newBaseCommitFor(worktreePath, repoPath, mergeBase, previousHead) : null;
    if (commit && previousHead) await this.deps.landingGit.mergeOntoNewBase(worktreePath, { commit, previousBranch: null, previousHead, message });
    else await this.deps.landingGit.mergeForResolution(worktreePath, mergeBase, message);
  }

  private async newBaseCommitFor(worktreePath: string, repoPath: string, branch: string, previousHead: string): Promise<string | null> {
    const commit = (await runGit(["rev-parse", await this.deps.landingGit.fetchTarget(repoPath, branch)], repoPath)).trim();
    const shared = (await runGit(["merge-base", "HEAD", commit], worktreePath)).trim();
    return (await isAncestor(worktreePath, shared, previousHead)) ? commit : null;
  }

  private pullRequestToMergeBefore(url: string): string | null {
    return this.taskCoordinator.listTasks().find((task) => task.stack && task.landings.some((landing) => landing.prUrl === url))?.stack?.prUrl ?? null;
  }

  private dependencyContext(): DependencyContext {
    return {
      targetBranchOf: (task) => this.targetBranchFor(task.homeProjectId, null, task.targetBranch),
      opensPullRequest: (task) => this.landsByPullRequest(task.homeProjectId),
      isDraft: (landing) => this.isDraftPullRequest(landing),
      holdsMergedWork: (base, earlier) => this.stackKeeper.holdsMergedWork(base, earlier),
    };
  }

  private homeDevRunOf(task: Task): Run | undefined {
    return task.devRunIds.map((runId) => this.requireRun(runId)).find((run) => run.projectId === task.homeProjectId);
  }

  private createStackKeeperHost(): StackKeeperHost {
    return {
      listTasks: () => this.taskCoordinator.listTasks(),
      findTask: (taskId) => this.findTask(taskId),
      repoPathOf: (projectId) => this.requireProject(projectId).repoPath,
      targetBranchOf: (task) => this.targetBranchFor(task.homeProjectId, null, task.targetBranch),
      homeDevRunOf: (task) => this.homeDevRunOf(task),
      hasActiveRun: (taskId) => this.hasActiveRun(taskId),
      setRunBase: (runId, baseCommit) => {
        this.updateRun(runId, { baseCommit });
      },
      setStack: (taskId, stack) => this.taskCoordinator.setStack(taskId, stack),
      recordMove: (taskId, move) => this.taskCoordinator.recordMove(taskId, move),
      stopForClosedBase: (taskId, missingWork) => this.stopForClosedBase(taskId, missingWork),
      createMoveFixTask: (task, landing, move) => this.createMoveFixTask(task, landing, move),
      turnOnAutoMerge: (taskId) => this.turnOnAutoMerge(taskId),
      withWorktree: (projectId, name, ref, work) => this.withTemporaryWorktree(projectId, name, ref, work),
      reportError: (message, error) => this.deps.reportError(message, error),
    };
  }

  private async withTemporaryWorktree<Result>(projectId: string, name: string, ref: string, work: (worktreePath: string) => Promise<Result>): Promise<Result> {
    const { repoPath } = this.requireProject(projectId);
    const worktreePath = runWorktreePath(repoPath, name);
    const remove = () => this.deps.deleteWorktree({ repoPath, worktreePath, worktreeName: name }, true);
    await remove();
    try {
      await this.deps.prepareWorktree(repoPath, name, worktreeBranchName(name), [], ref, []);
      return await work(worktreePath);
    } finally {
      await remove().catch((error: unknown) => this.deps.reportError(`Could not remove the worktree ${name}`, error));
    }
  }

  private async stopForClosedBase(taskId: string, missingWork: MissingWork | null): Promise<void> {
    if (this.pulling.has(taskId)) return;
    await this.taskCoordinator.stopForClosedBase(taskId, missingWork);
    for (const run of this.listRuns().filter((candidate) => candidate.taskId === taskId && (candidate.status === "queued" || candidate.status === "running"))) await this.stopRun(run.id);
  }

  private async createMoveFixTask(task: Task, landing: OpenLanding, { branch, previousHead, conflicted }: { branch: string; previousHead: string; conflicted: string[] }): Promise<void> {
    const number = Number(landing.prUrl.split("/").pop());
    const pullRequest = { number, title: task.title, url: landing.prUrl, branch: landing.branch, baseRef: branch };
    const cause = `Pull request #${number} "${task.title}" (${landing.prUrl}) was built on ${task.stack?.prUrl ?? "an earlier pull request"}, which is now merged into \`${branch}\`. Moving it there conflicts in: ${conflicted.join(", ")}.`;
    await this.createPullRequestFixTask({
      projectId: task.homeProjectId,
      url: landing.prUrl,
      number,
      branch: landing.branch,
      title: `Resolve conflicts of PR #${number} with ${branch}`,
      goal: null,
      mergeBase: branch,
      previousHead,
      description: conflictFixText(pullRequest, cause, { checkCommands: this.checkCommandsOf(task.homeProjectId), developerCommands: this.developerCommandsOf(task.homeProjectId), changedFiles: conflicted, repositoryFiles: await this.filesOnBranch(task.homeProjectId, landing.branch) }),
    });
  }

  private async turnOnAutoMerge(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (task.stopKind !== null || !mayMergeByItself(task)) return;
    for (const landing of task.landings) {
      const settings = this.repositorySettings.get(landing.projectId);
      if (settings?.landing !== "pr-auto-merge" || landing.state !== "open" || !landing.prUrl || (landing.pullRequest?.setupTodos.length ?? 0) > 0) continue;
      try {
        // A fix task may have landed on the branch since the task ended, for example to resolve the conflicts of the move.
        const headSha = await this.deps.landingGit.fetchTarget(this.requireProject(landing.projectId).repoPath, landing.branch);
        const baseRef = this.targetBranchFor(landing.projectId, taskId);
        if ((await this.readHeadChanges({ projectId: landing.projectId, url: landing.prUrl, baseRef, headSha })).length > 0) continue;
        await this.deps.landingGit.enableAutoMerge(this.requireProject(landing.projectId).repoPath, landing.prUrl, settings.mergeMethod);
        await this.taskCoordinator.recordAutoMerge(taskId, landing.prUrl);
      } catch (error) {
        this.deps.reportError(`Auto-merge could not be turned on for ${landing.prUrl}`, error);
      }
    }
  }

  private deepReviewAgentId(): string | null {
    const reviewers = this.team.listAgents().filter((agent) => agent.role === "review");
    return (reviewers.find((agent) => agent.id === "deep-reviewer") ?? reviewers.find((agent) => agent.model === "opus"))?.id ?? this.pullRequestReviewAgentId();
  }

  private async startPullRequestReviewRun(spec: ReviewRunSpec): Promise<Run> {
    const id = this.deps.createId();
    const run = createRunRecord({
      id,
      projectId: spec.projectId,
      prompt: spec.prompt,
      worktreeName: `pr-review-${id}`,
      baseCommit: spec.headSha,
      createdAt: this.deps.now().toISOString(),
      role: "pr-review",
      agentId: spec.isDeep ? this.deepReviewAgentId() : this.pullRequestReviewAgentId(),
      extraDirs: spec.extraDirs,
    });
    this.runs.set(id, run);
    this.deps.notify({ notification: "run-updated", run });
    await this.persist();
    this.startQueuedRuns();
    return this.requireRun(id);
  }

  private fixTaskDraftOf(spec: FixTaskSpec): TaskDraft & { homeProjectId: string } {
    const quick = this.team.listWorkflows().find((workflow) => workflow.id === "quick");
    return {
      homeProjectId: spec.projectId,
      title: spec.title.slice(0, 200),
      description: spec.description,
      goal: spec.goal ? { condition: spec.goal, rounds: 4 } : null,
      mode: quick ? { kind: "workflow", workflowId: quick.id } : { kind: "auto" },
      priority: "P1",
      risk: "low",
      dependsOn: [],
      targetBranch: null,
      parentId: null,
      integrationBranch: null,
    };
  }

  // What is left of the money one pull request may cost, so a single fix cannot use more than all of it.
  private fixTaskBudgetOf({ projectId, maxCostUsd }: FixTaskSpec): TaskBudget | null {
    if (maxCostUsd === undefined) return null;
    const budget = (this.repositorySettings.get(projectId)?.antiStuck ?? DEFAULT_ANTI_STUCK).budget;
    return { ...budget, costUsd: Math.min(budget.costUsd ?? maxCostUsd, maxCostUsd) };
  }

  private async createPullRequestFixTask(spec: FixTaskSpec): Promise<Task> {
    const task = await this.taskCoordinator.createTask({ ...this.fixTaskDraftOf(spec), source: null, hold: false, fixesPullRequest: fixedPullRequestOf(spec), budget: this.fixTaskBudgetOf(spec) });
    this.pumpTasks();
    return task;
  }

  listPullRequestReviews(): PullRequestReview[] {
    return this.pullRequestReviewer?.list() ?? [];
  }

  async reviewPullRequestsNow(id: string | undefined): Promise<PullRequestReview[]> {
    if (!this.pullRequestReviewer) throw new OrchestratorError("The PR Reviewer Worker is not available in this daemon");
    if (id) {
      await this.pullRequestReviewer.reviewAgain(id);
      return this.pullRequestReviewer.list();
    }
    await this.background.track(this.pullRequestReviewer.poll());
    await this.background.track(this.taskCoordinator.checkLandings({ isForced: true }));
    return this.pullRequestReviewer.list();
  }

  private isDraftPullRequest({ projectId, prUrl, pullRequest }: TaskLanding): boolean {
    const review = prUrl && this.isWatchedByWorker(projectId, prUrl) ? this.pullRequestReviewer?.reviewOf(prUrl) : undefined;
    return review?.isDraft ?? pullRequest?.isDraft ?? false;
  }

  private isWatchedByWorker(projectId: string, url: string): boolean {
    const settings = this.pullRequestReviewerSettings();
    return Boolean(settings?.isEnabled && settings.projectIds.includes(projectId) && this.pullRequestReviewer?.reviewOf(url));
  }

  listSetupConfirmations(): SetupConfirmation[] {
    return [...this.setupConfirmations];
  }

  async confirmPullRequestSetup(url: string, items: readonly string[]): Promise<PullRequestReview[]> {
    const previous = this.confirmingSetup.get(url) ?? Promise.resolve();
    const confirming = previous.catch(() => undefined).then(() => this.confirmSetupOnce(url, items));
    this.confirmingSetup.set(url, confirming);
    try {
      await confirming;
    } finally {
      if (this.confirmingSetup.get(url) === confirming) this.confirmingSetup.delete(url);
    }
    return this.listPullRequestReviews();
  }

  private projectOfPullRequest(url: string): Project {
    const landing = this.taskCoordinator.listTasks().flatMap((task) => task.landings).find((candidate) => candidate.prUrl === url);
    const projectId = landing?.projectId ?? this.pullRequestReviewer?.reviewOf(url)?.projectId;
    if (!projectId) throw new OrchestratorError(`Agent Fleet does not know the pull request ${url}`);
    return this.requireProject(projectId);
  }

  private async writePullRequestBody(source: PullRequestSource, repoPath: string, url: string, body: string): Promise<string> {
    try {
      return await source.writeBody(repoPath, url, body);
    } catch (error) {
      throw new OrchestratorError(`GitHub did not accept the change, so the setup of ${url} is not confirmed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  private async confirmSetupOnce(url: string, items: readonly string[]): Promise<void> {
    const source = this.deps.pullRequests?.source;
    if (!source) throw new OrchestratorError("This daemon cannot change pull requests");
    const project = this.projectOfPullRequest(url);
    const { body, isOpen } = await source.readBody(project.repoPath, url);
    if (!isOpen) throw new OrchestratorError(`The pull request ${url} is not open any more`);
    const ticked = tickBoxes(body, items);
    if (ticked.missing.length > 0) throw new OrchestratorError(`The pull request description changed: it no longer has "${ticked.missing.join('", "')}". Check pull requests again, then confirm what is listed.`);
    const written = ticked.body === body ? body : await this.writePullRequestBody(source, project.repoPath, url, ticked.body);
    const stillOpen = new Set(openBoxesOf(written));
    if (items.some((item) => stillOpen.has(item))) throw new OrchestratorError(`GitHub kept the setup boxes of ${url} open; try again`);
    this.setupConfirmations = [...this.setupConfirmations, { url, projectId: project.id, items: [...items], confirmedBy: userInfo().username, confirmedAt: this.deps.now().toISOString() }];
    this.taskCoordinator.applyPullRequestBody(url, written);
    await this.pullRequestReviewer?.applyBody(url, written);
    await this.persist();
  }

  static async create(unlockedDeps: OrchestratorDependencies): Promise<RunOrchestrator> {
    const lock = new RepoLock();
    const deps: OrchestratorDependencies = {
      ...unlockedDeps,
      prepareWorktree: (repoPath, ...rest) => lock.run(repoPath, () => unlockedDeps.prepareWorktree(repoPath, ...rest)),
      deleteWorktree: (location, isUnmergedBranchConfirmed) => lock.run(location.repoPath, () => unlockedDeps.deleteWorktree(location, isUnmergedBranchConfirmed)),
      landingGit: lockLandingGit(unlockedDeps.landingGit, lock),
      ...(unlockedDeps.pullRequests
        ? {
            pullRequests: {
              ...unlockedDeps.pullRequests,
              source: {
                ...unlockedDeps.pullRequests.source,
                fetchHead: (repoPath: string, pullNumber: number) => lock.run(repoPath, () => (unlockedDeps.pullRequests as PullRequestReviewSettings).source.fetchHead(repoPath, pullNumber)),
              },
            },
          }
        : {}),
    };
    const orchestrator = new RunOrchestrator(deps, await deps.store.load());
    orchestrator.lastBeatAt = deps.now().getTime();
    await orchestrator.endOrphanedAgents(orchestrator.runsLeftBehind());
    orchestrator.taskCoordinator.markInterruptedTasks(await orchestrator.markActiveRunsInterrupted());
    await orchestrator.persist();
    orchestrator.startQueuedRuns();
    if (deps.issuePollMinutes > 0) orchestrator.issuePoller.start(deps.issuePollMinutes * MS_PER_MINUTE);
    if (orchestrator.teamFile.path) await orchestrator.attachTeamFile(orchestrator.teamFile.path);
    if (deps.schedulerIntervalMs > 0) setInterval(() => orchestrator.pumpTasks(), deps.schedulerIntervalMs).unref();
    if (deps.sweep.intervalMinutes > 0) {
      setInterval(() => orchestrator.runSweep().catch((error: unknown) => deps.reportError("The sweep failed", error)), deps.sweep.intervalMinutes * MS_PER_MINUTE).unref();
    }
    const guardIntervalMs = deps.guardIntervalMs ?? DEFAULT_GUARD_INTERVAL_MS;
    if (guardIntervalMs > 0) setInterval(() => orchestrator.runGuard().catch((error: unknown) => deps.reportError("The guard failed", error)), guardIntervalMs).unref();
    orchestrator.pumpTasks();
    if (orchestrator.pullRequestReviewer) {
      await orchestrator.pullRequestReviewer.load();
      orchestrator.schedulePullRequestReviews();
    }
    if (orchestrator.taskRescuer) {
      await orchestrator.taskRescuer.load();
      orchestrator.scheduleTaskRescues();
    }
    return orchestrator;
  }

  listSkills(): Promise<SkillSummary[]> {
    return this.team.listSkills();
  }

  listAgents(): AgentProfile[] {
    return this.team.listAgents();
  }

  async saveAgent(draft: AgentDraft): Promise<AgentProfile> {
    const agent = await this.team.saveAgent(draft, new Set(this.projects.map((project) => project.id)));
    await this.persistTeam();
    return agent;
  }

  async deleteAgent(agentId: string): Promise<void> {
    this.team.deleteAgent(agentId);
    await this.persistTeam();
  }

  getTeamFile(): TeamFileStatus {
    return { ...this.teamFile };
  }

  async setTeamFile(path: string | null): Promise<TeamFileStatus> {
    if (this.teamFile.path) unwatchFile(this.teamFile.path);
    this.teamFile = { path, loadedAt: null, error: null };
    this.teamFileHash = null;
    if (path) await this.attachTeamFile(path);
    await this.persist();
    return this.getTeamFile();
  }

  private async attachTeamFile(path: string): Promise<void> {
    const text = await readTeamFile(path);
    if (text === null) await this.exportTeamFile(path);
    else await this.loadTeamFile(path, text);
    watchFile(path, { interval: TEAM_FILE_POLL_MS }, () => {
      readTeamFile(path)
        .then((changed) => (changed !== null && hashText(changed) !== this.teamFileHash ? this.loadTeamFile(path, changed) : undefined))
        .catch((error: unknown) => this.deps.reportError(`Reading team file ${path} failed`, error));
    });
  }

  private async exportTeamFile(path: string): Promise<void> {
    const renamed = new Map(this.team.listAgents().map((agent) => [agent.id, slugify(agent.name)]));
    const agents = this.team.listAgents().map((agent) => ({ ...agent, id: renamed.get(agent.id) ?? agent.id }));
    const workflows = this.team.listWorkflows().map((workflow) => ({
      ...workflow,
      id: slugify(workflow.name),
      steps: workflow.steps.map((step) => ({ ...step, agentId: renamed.get(step.agentId) ?? step.agentId })),
    }));
    const text = serializeTeam({ agents, workflows, repositories: [...this.repositorySettings.values()], riskWorkflows: this.riskWorkflows }, this.workspaces, this.projects, path);
    await writeTeamFile(path, text);
    await this.loadTeamFile(path, text);
  }

  private async loadTeamFile(path: string, text: string): Promise<void> {
    this.teamFileHash = hashText(text);
    try {
      const resolved = resolveTeamFile(text, path, this.projects);
      await this.team.replaceAll(resolved, new Set(this.projects.map((project) => project.id)));
      this.repositorySettings = new Map(resolved.repositories.map((settings) => [settings.projectId, settings]));
      await this.refreshSecrets().catch((error: unknown) => this.deps.reportError("Could not read the linked .env files to mask their values; runs read them again before they start", error));
      this.riskWorkflows = resolved.riskWorkflows;
      for (const entry of resolved.workspaces) {
        await this.team.assertSkillsInstalled(entry.sharedSkills);
        this.workspaces = this.workspaces.map((workspace) =>
          workspace.name.toLowerCase() === entry.name.toLowerCase() ? { ...workspace, sharedSkills: entry.sharedSkills, contextPath: entry.contextPath, claudeMdExcludes: entry.claudeMdExcludes } : workspace,
        );
      }
      this.teamFile = { path, loadedAt: this.deps.now().toISOString(), error: null };
    } catch (error) {
      if (!(error instanceof TeamFileError || error instanceof TeamError)) throw error;
      this.teamFile = { ...this.teamFile, path, error: `${error.message} (kept the previous team)` };
    }
    await this.persist();
  }

  private async persistTeam(): Promise<void> {
    if (this.teamFile.path) {
      const text = serializeTeam(
        { agents: this.team.listAgents(), workflows: this.team.listWorkflows(), repositories: [...this.repositorySettings.values()], riskWorkflows: this.riskWorkflows },
        this.workspaces,
        this.projects,
        this.teamFile.path,
      );
      await writeTeamFile(this.teamFile.path, text);
      this.teamFileHash = hashText(text);
    }
    await this.persist();
  }

  listWorkflows(): Workflow[] {
    return this.team.listWorkflows();
  }

  async saveWorkflow(draft: WorkflowDraft): Promise<Workflow> {
    const workflow = this.team.saveWorkflow(draft);
    await this.persistTeam();
    return workflow;
  }

  async deleteWorkflow(workflowId: string): Promise<void> {
    this.team.deleteWorkflow(workflowId);
    await this.persistTeam();
  }

  listTasks(): Task[] {
    return this.taskCoordinator.listTasks();
  }

  listIssueSources(): IssueSource[] {
    return this.issuePoller.list();
  }

  async saveIssueSource(source: Pick<IssueSource, "projectId" | "label" | "workflowId" | "isEnabled">): Promise<IssueSource> {
    this.requireProject(source.projectId);
    this.team.requireWorkflow(source.workflowId);
    const saved = this.issuePoller.save(source);
    await this.persist();
    return saved;
  }

  async deleteIssueSource(projectId: string): Promise<void> {
    this.issuePoller.remove(projectId);
    await this.persist();
  }

  pollIssueSource(projectId: string): Promise<IssueSource> {
    return this.issuePoller.poll(projectId);
  }

  private async createTaskFromIssue(source: IssueSource, issue: GitHubIssue): Promise<void> {
    try {
      await this.taskCoordinator.createTask({
        homeProjectId: source.projectId,
        mode: { kind: "workflow", workflowId: this.team.requireWorkflow(source.workflowId).id },
        targetBranch: null,
        parentId: null,
        integrationBranch: null,
        priority: "P2",
        risk: null,
        dependsOn: [],
        title: `#${issue.number} ${issue.title}`.slice(0, MAX_TASK_TITLE_LENGTH),
        description: `${issue.body.slice(0, MAX_ISSUE_BODY_LENGTH)}\n\nGitHub issue: ${issue.url}`,
        goal: null,
        source: { kind: "github-issue", number: issue.number, url: issue.url },
        hold: false,
      });
      this.pumpTasks();
    } catch (error) {
      if (error instanceof TeamError || error instanceof TaskError) throw new IssueSourceError(`Issue #${issue.number} could not become a task: ${error.message}`);
      throw error;
    }
  }

  async checkTask(input: CheckTaskParams): Promise<TaskCheckResult> {
    if (input.mode.kind === "workflow") this.team.requireWorkflow(input.mode.workflowId);
    this.assertTargetBranchAllowed(input.homeProjectId, input.targetBranch);
    const { proofs, ...draft } = input;
    return this.taskCoordinator.checkDraft(draft, proofs);
  }

  async createTask(input: CreateTaskParams): Promise<Task> {
    if (input.mode.kind === "workflow") this.team.requireWorkflow(input.mode.workflowId);
    this.assertTargetBranchAllowed(input.homeProjectId, input.targetBranch);
    const { hold, ...draft } = input;
    const integrationBranch = draft.integrationBranch?.trim();
    if (integrationBranch && !draft.parentId) {
      await this.deps.landingGit.ensureRemoteBranch(this.requireProject(input.homeProjectId).repoPath, integrationBranch, this.targetBranchFor(input.homeProjectId, null, input.targetBranch));
    }
    const task = await this.taskCoordinator.createTask({ ...draft, source: null, hold: hold ?? false });
    this.pumpTasks();
    return task;
  }

  async updateTask(taskId: string, draft: Omit<TaskDraftParams, "homeProjectId">): Promise<Task> {
    if (draft.mode.kind === "workflow") this.team.requireWorkflow(draft.mode.workflowId);
    const homeProjectId = this.taskCoordinator.listTasks().find((task) => task.id === taskId)?.homeProjectId;
    if (homeProjectId) this.assertTargetBranchAllowed(homeProjectId, draft.targetBranch);
    const updated = await this.taskCoordinator.updateTask(taskId, draft);
    this.fillDescriptionSummaries();
    return updated;
  }

  async startTasks(taskIds: readonly string[]): Promise<Task[]> {
    const tasks = await this.taskCoordinator.startTogether(taskIds);
    this.pumpTasks();
    return tasks;
  }

  async stopTasks(taskIds: readonly string[]): Promise<Task[]> {
    for (const taskId of taskIds) await this.stopTask(taskId);
    const isAnyRunStopping = () => this.listRuns().some((run) => taskIds.includes(run.taskId ?? "") && run.status === "running");
    for (let attempt = 0; attempt < STOP_SETTLE_ATTEMPTS && isAnyRunStopping(); attempt++) await delay(STOP_SETTLE_INTERVAL_MS);
    return taskIds.map((taskId) => this.requireTask(taskId));
  }

  private async stopTask(taskId: string): Promise<void> {
    const task = this.requireTask(taskId);
    if (task.stage === "backlog") {
      await this.taskCoordinator.holdTogether([taskId]);
      return;
    }
    const activeRuns = this.listRuns().filter((run) => run.taskId === taskId && (run.status === "queued" || run.status === "running"));
    if (activeRuns.length === 0) throw new OrchestratorError(`Task ${taskId} is ${task.stage} and has no agent running to stop`);
    for (const run of activeRuns) {
      const stopped = await this.stopRun(run.id);
      if (run.status === "queued") await this.taskCoordinator.onRunFinished(stopped);
    }
    await this.persist();
  }

  private requireTask(taskId: string): Task {
    const task = this.findTask(taskId);
    if (!task) throw new OrchestratorError(`Task ${taskId} does not exist`);
    return task;
  }

  holdTasks(taskIds: readonly string[]): Promise<Task[]> {
    return this.taskCoordinator.holdTogether(taskIds);
  }

  async resubmitTask(taskId: string): Promise<Task> {
    const task = await this.taskCoordinator.resubmit(taskId);
    this.pumpTasks();
    return task;
  }

  pumpTasks(): void {
    if (this.isNewWorkBlocked()) return;
    this.pumping = this.pumping
      .then(() => (this.isNewWorkBlocked() ? undefined : this.taskCoordinator.checkLandings()))
      .then(() => (this.isNewWorkBlocked() ? undefined : this.stackKeeper.follow()))
      .then(() => (this.isNewWorkBlocked() ? undefined : this.stackKeeper.checkMergedWork(this.dependencyContext())))
      .then(() => (this.isNewWorkBlocked() ? undefined : this.taskCoordinator.recordDependencyWaits()))
      .then(() => (this.isNewWorkBlocked() ? undefined : this.retryEndingOrphanedAgents()))
      .then(() => {
        if (this.isPaused() || this.isNewWorkBlocked()) return;
        this.startQueuedRuns();
        return this.startWaitingTasks();
      })
      .catch((error: unknown) => this.deps.reportError("Starting tasks from the backlog failed", error));
    void this.background.track(this.pumping);
    this.taskCoordinator.fillMissingSummaries().catch((error: unknown) => this.deps.reportError("Summarizing stopped tasks failed", error));
    this.fillDescriptionSummaries();
  }

  private fillDescriptionSummaries(): void {
    this.taskCoordinator.fillDescriptionSummaries().catch((error: unknown) => this.deps.reportError("Summarizing what the tasks do failed", error));
  }

  summarizeTaskOnOpen(taskId: string): { accepted: true } {
    this.taskCoordinator
      .summarizeDescriptionOf(taskId)
      .then(() => this.fillDescriptionSummaries())
      .catch((error: unknown) => this.deps.reportError(`Summarizing what task ${taskId} does failed`, error));
    return { accepted: true };
  }

  summarizeTaskCard(taskId: string, note: TaskCardNote): { accepted: true } {
    this.taskCoordinator.summarizeCardOf(taskId, note).catch((error: unknown) => this.deps.reportError(`Summarizing the card of task ${taskId} failed`, error));
    return { accepted: true };
  }

  private async summaryMask(): Promise<SecretMask> {
    const mask = new SecretMask();
    mask.replace(await this.readSecretsOf((linkPaths) => [...linkPaths, ENV_FILE]));
    return mask;
  }

  private async summarizeMaskedCard({ title, note }: CardToSummarize): Promise<CardSummary | null> {
    if (!this.deps.summarizeCard) return null;
    const mask = await this.summaryMask();
    return this.deps.summarizeCard({ title: mask.mask(title), note: { ...note, items: note.items.map((item) => mask.mask(item)) } });
  }

  private async summarizeMaskedDescription({ title, description }: DescriptionToSummarize): Promise<string | null> {
    if (!this.deps.summarizeDescription) return null;
    const mask = await this.summaryMask();
    return this.deps.summarizeDescription({ title: mask.mask(title), description: mask.mask(description) });
  }

  // Starting a task can run its acceptance commands first (minutes of real evals), so each start
  // runs on its own: one task's checks never hold back the others waiting for a free slot.
  private async startWaitingTasks(): Promise<void> {
    const tasks = this.taskCoordinator.listTasks();
    const capacity = this.maxConcurrentRuns() - countActiveTasks(tasks) - tasks.filter((task) => this.pulling.has(task.id) && task.stage === "backlog").length;
    for (const task of pickTasksToStart(tasks.filter((candidate) => !this.pulling.has(candidate.id) && this.areAgentsStopped(candidate.interruption?.runIds ?? [])), capacity, this.dependencyContext())) {
      this.pulling.add(task.id);
      this.taskCoordinator
        .pull(task.id)
        .catch((error: unknown) => this.deps.reportError(`Starting task ${task.id} failed`, error))
        .finally(() => this.pulling.delete(task.id));
    }
  }

  private workflowForTask(task: Task, risk: TaskRisk): Workflow {
    if (task.mode.kind === "workflow") return this.team.requireWorkflow(task.mode.workflowId);
    if (task.mode.kind === "goal-only") return this.team.goalWorkflow({ includeReview: task.mode.review });
    const workflows = this.team.listWorkflows();
    const preferredId = this.riskWorkflows[risk] ?? DEFAULT_RISK_WORKFLOW_IDS[risk];
    const workflow = workflows.find((candidate) => candidate.id === preferredId) ?? workflows[0];
    if (!workflow) throw new TeamError("There is no workflow to run the task with; add one in the Team tab");
    return workflow;
  }

  private describeDevelopersFor(projectId: string): string {
    return this.workspaceProjectsOf(projectId)
      .map((project) => {
        const developer = this.team.developerFor(project.id);
        if (!developer) return `- ${project.name}: no developer agent`;
        const commands = developer.commandAllowlist.length > 0 ? developer.commandAllowlist.join(", ") : "none (can only read and edit files)";
        return `- ${project.name}: ${developer.name}; allowed commands: ${commands}`;
      })
      .join("\n");
  }

  private allowedTargetBranches(projectId: string): string[] {
    const settings = this.repositorySettings.get(projectId);
    const defaultBranch = settings?.targetBranch ?? DEFAULT_TARGET_BRANCH;
    return [...new Set([defaultBranch, ...(settings?.allowedTargetBranches ?? [])])];
  }

  private assertTargetBranchAllowed(projectId: string, targetBranch: string | null): void {
    const wanted = targetBranch?.trim();
    if (!wanted) return;
    const allowed = this.allowedTargetBranches(projectId);
    if (!allowed.includes(wanted)) throw new OrchestratorError(`Target branch ${wanted} is not allowed for this repository; allowed: ${allowed.join(", ")}`);
  }

  private targetBranchFor(projectId: string, taskId: string | null, requested: string | null = null): string {
    const wanted = requested?.trim() || this.taskCoordinator.listTasks().find((task) => task.id === taskId)?.targetBranch;
    const allowed = this.allowedTargetBranches(projectId);
    return wanted && allowed.includes(wanted) ? wanted : (allowed[0] ?? DEFAULT_TARGET_BRANCH);
  }

  // A heuristic: rules whose pull request body must mention an issue ("#123", "Closes", "issue").
  private requiresIssue(projectId: string): boolean {
    const pattern = this.repositorySettings.get(projectId)?.pullRequestRules?.bodyPattern ?? "";
    return /#|issue|closes|fixes|resolves/i.test(pattern);
  }

  private rescuerActsOn(projectId: string): boolean {
    const settings = this.workerSettings.get(TASK_RESCUER_ID);
    return Boolean(this.taskRescuer && settings?.isEnabled && settings.mode === "merge" && (settings.projectIds.length === 0 || settings.projectIds.includes(projectId)));
  }

  private landsByPullRequest(projectId: string): boolean {
    const landing = this.repositorySettings.get(projectId)?.landing ?? "local";
    return landing !== "local";
  }

  private async compareChecks(taskId: string): Promise<string> {
    const task = this.findTask(taskId);
    if (!task) return "The task no longer exists.";
    const comparisons: CheckComparison[] = [];
    for (const runId of task.devRunIds) {
      const run = this.requireRun(runId);
      const commands = (this.team.devAgentFor(run.projectId)?.commandAllowlist ?? []).filter(isCheckCommand);
      if (!run.worktreePath || !run.baseCommit || commands.length === 0) continue;
      const project = this.requireProject(run.projectId);
      const inWorktree = await runChecks(commands, run.worktreePath);
      const baseName = `check-${this.deps.createId()}`;
      const basePath = runWorktreePath(project.repoPath, baseName);
      try {
        const repository = this.repositorySettings.get(project.id);
        await this.deps.prepareWorktree(project.repoPath, baseName, worktreeBranchName(baseName), repository?.linkPaths ?? [], run.baseCommit, repository?.setupCommands ?? []);
        comparisons.push({ repository: project.name, inWorktree, atBase: await runChecks(commands, basePath) });
      } finally {
        await this.deps.deleteWorktree({ repoPath: project.repoPath, worktreePath: basePath, worktreeName: baseName }, true).catch((error: unknown) => this.deps.reportError(`Could not remove the check worktree ${baseName}`, error));
      }
    }
    return describeComparisons(comparisons);
  }

  private gatesOf(projectId: string): string[] {
    return this.repositorySettings.get(projectId)?.gates ?? [];
  }

  private async developerLogOf(taskId: string): Promise<string> {
    const task = this.findTask(taskId);
    if (!task) return "The task no longer exists.";
    const runs = task.devRunIds.map((runId) => this.requireRun(runId));
    const run = runs.filter((candidate) => candidate.projectId === task.homeProjectId).at(-1) ?? runs.at(-1);
    if (!run) return "The task has no developer run yet.";
    return describeRunLog(await this.deps.runLog.read(run.id));
  }

  private async gatesFailingAtBase(project: Project, baseCommit: string | null, commands: readonly string[]): Promise<Set<string>> {
    if (!baseCommit || commands.length === 0) return new Set();
    const baseName = `gate-${this.deps.createId()}`;
    const basePath = runWorktreePath(project.repoPath, baseName);
    try {
      const repository = this.repositorySettings.get(project.id);
      await this.deps.prepareWorktree(project.repoPath, baseName, worktreeBranchName(baseName), repository?.linkPaths ?? [], baseCommit, repository?.setupCommands ?? []);
      const atBase = await runChecks(commands, basePath);
      return new Set(atBase.filter(isFailure).map((result) => result.command));
    } catch (error) {
      this.deps.reportError(`Could not run the failing gates of ${project.name} at the base commit`, error);
      return new Set();
    } finally {
      await this.deps.deleteWorktree({ repoPath: project.repoPath, worktreePath: basePath, worktreeName: baseName }, true).catch((error: unknown) => this.deps.reportError(`Could not remove the gate worktree ${baseName}`, error));
    }
  }

  private async runInHomeWorktree(taskId: string, commands: readonly string[], timeoutMs?: number): Promise<CheckResult[]> {
    const task = this.findTask(taskId);
    const run = task?.devRunIds.map((runId) => this.requireRun(runId)).find((candidate) => candidate.projectId === task.homeProjectId);
    if (!run?.worktreePath || commands.length === 0) return [];
    const results = await runChecks(commands, run.worktreePath, timeoutMs);
    return timeoutMs === undefined ? this.rerunPassingFailures(results, run.worktreePath) : results;
  }

  // Measuring scripts a repository declared (antiStuck.protectedPaths) that the developer changed are
  // put back before the checks run. Nothing else is: a file a command merely names may be the
  // product itself, or a test the task has to extend.
  private async restoreProtected(run: Run): Promise<string[]> {
    const { policy, protectedPaths } = this.antiStuckOf(run.projectId);
    const worktree = run.worktreePath;
    const base = run.baseCommit;
    if (policy !== "enforce" || !worktree || !base || protectedPaths.length === 0) return [];
    const changed = (await runGit(["diff", "--name-only", "--no-renames", "--diff-filter=MD", base], worktree)).split("\n").map((line) => line.trim()).filter(Boolean);
    const restored = matchingPaths(changed, protectedPaths);
    if (restored.length > 0) await runGit(["checkout", base, "--", ...restored], worktree);
    return restored;
  }

  private async verifyTask(taskId: string, requiredGates: readonly GateCheck[]): Promise<VerificationOutcome> {
    const task = this.findTask(taskId);
    if (!task) return { ran: false, passed: true, report: "", failures: [] };
    const sections: string[] = [];
    const failures: string[] = [];
    const fingerprints: string[] = [];
    const passing: string[] = [];
    let blocking: VerificationOutcome["blocking"] = null;
    for (const runId of task.devRunIds) {
      const run = this.requireRun(runId);
      const acceptance = run.projectId === task.homeProjectId && this.antiStuckOf(run.projectId).rerunAcceptance ? task.acceptance : [];
      const commands = [...new Set([...this.gatesOf(run.projectId), ...acceptance])];
      if (!run.worktreePath || commands.length === 0) continue;
      const project = this.requireProject(run.projectId);
      const restored = await this.restoreProtected(run);
      if (restored.length > 0) sections.push(`## ${project.name}: measuring scripts put back\n\nThe developer changed ${restored.map((file) => `\`${file}\``).join(", ")}, which this repository protects (antiStuck.protectedPaths), so Agent Fleet put them back as they are on the target branch before running the commands.`);
      const results = await this.rerunPassingFailures(await runChecks(commands, run.worktreePath), run.worktreePath);
      const gates = new Set(this.gatesOf(run.projectId));
      // A gate a criterion asks for must really pass: failing without the task's changes too, or
      // finding no test to run, does not excuse it.
      const required = new Set(requiredGates.filter(({ projectId }) => projectId === run.projectId).map(({ command }) => command));
      const isFailing = (result: CheckResult) => isFailure(result) || (required.has(result.command) && (result.exitCode !== 0 || passedWithoutTests(result)));
      const failingGates = results.filter((result) => gates.has(result.command) && !required.has(result.command) && isFailure(result)).map((result) => result.command);
      const failingAtBase = await this.gatesFailingAtBase(project, run.baseCommit, failingGates);
      const lines = results.map((result) => {
        if (!isFailing(result)) {
          if (!passedWithoutTests(result)) passing.push(checkName(project.name, result.command));
          return describeResult(result);
        }
        if (failingAtBase.has(result.command)) return `${describeResult(result)}\n\nThis gate fails the same way at the base commit, without the task's changes, so it is an existing failure and does not count against this task.`;
        failures.push(`${project.name}: \`${result.command}\``);
        fingerprints.push(fingerprintFailure(checkName(project.name, result.command), result.tail));
        const kind = classifyCheckFailure(result);
        if (!blocking && (kind === "environment" || kind === "permission")) blocking = { kind, detail: `${project.name}: \`${result.command}\` — ${firstMatchingLine(result)}` };
        return required.has(result.command) ? `${describeResult(result)}\n\nA criterion of the task asks for this check, so the task is not done until it passes${passedWithoutTests(result) ? " with at least one test run" : ""}.` : describeResult(result);
      });
      sections.push([`## ${project.name}`, "", ...lines].join("\n"));
    }
    if (sections.length === 0) return { ran: false, passed: true, report: "", failures: [] };
    return { ran: true, passed: failures.length === 0, report: sections.join("\n\n"), failures, fingerprints, passing, blocking };
  }

  private async prepareConflictResolution(taskId: string): Promise<string[]> {
    const task = this.findTask(taskId);
    const conflicted: string[] = [];
    for (const runId of task?.devRunIds ?? []) {
      const run = this.requireRun(runId);
      const branch = this.integrationBranchOf(run);
      if (!branch || !run.worktreePath || !run.baseCommit) continue;
      await this.deps.landingGit.commitAll(run.worktreePath, `wip: ${task?.title ?? runId}`, run.baseCommit);
      conflicted.push(...(await this.deps.landingGit.mergeForResolution(run.worktreePath, branch, `Merge ${branch} into the work of task ${taskId.slice(0, 8)}`)));
      const project = this.requireProject(run.projectId);
      this.updateRun(runId, { baseCommit: (await runGit(["rev-parse", `origin/${branch}`], project.repoPath)).trim() });
    }
    if (task?.stack && !task.fixesPullRequest) conflicted.push(...(await this.stackKeeper.prepareResolution(taskId, `wip: ${task.title}`)));
    return conflicted;
  }

  private findTask(taskId: string | null): Task | undefined {
    return taskId ? this.taskCoordinator.listTasks().find((task) => task.id === taskId) : undefined;
  }

  private integrationBranchOf(run: Run): string | null {
    const task = this.findTask(run.taskId);
    if (task?.fixesPullRequest && task.homeProjectId === run.projectId) return task.fixesPullRequest.branch;
    const parent = this.findTask(task?.parentId ?? null);
    return parent?.integrationBranch && parent.homeProjectId === run.projectId ? parent.integrationBranch : null;
  }

  private async pullRequestBase(run: Run, repoPath: string): Promise<{ baseCommit: string; startCommit: string }> {
    const revParse = async (ref: string) => (await runGit(["rev-parse", ref], repoPath)).trim();
    const task = this.findTask(run.taskId);
    const parentBranch = this.integrationBranchOf(run);
    if (parentBranch) {
      await this.deps.landingGit.ensureRemoteBranch(repoPath, parentBranch, this.targetBranchFor(run.projectId, task?.parentId ?? null));
      const commit = await revParse(await this.deps.landingGit.fetchTarget(repoPath, parentBranch));
      return { baseCommit: commit, startCommit: commit };
    }
    if (task?.stack && task.homeProjectId === run.projectId) {
      const commit = await this.stackedStartCommit(run, task.id, task.stack, repoPath);
      return { baseCommit: commit, startCommit: commit };
    }
    const target = this.targetBranchFor(run.projectId, run.taskId);
    const targetCommit = await revParse(await this.deps.landingGit.fetchTarget(repoPath, target));
    if (!task?.integrationBranch || task.homeProjectId !== run.projectId) return { baseCommit: targetCommit, startCommit: targetCommit };
    await this.deps.landingGit.ensureRemoteBranch(repoPath, task.integrationBranch, target);
    const integrationCommit = await revParse(await this.deps.landingGit.fetchTarget(repoPath, task.integrationBranch));
    const mergeBase = (await runGit(["merge-base", targetCommit, integrationCommit], repoPath)).trim();
    return { baseCommit: mergeBase, startCommit: integrationCommit };
  }

  private async stackedStartCommit(run: Run, taskId: string, stack: TaskStack, repoPath: string): Promise<string> {
    let commit: string;
    try {
      commit = (await runGit(["rev-parse", await this.deps.landingGit.fetchTarget(repoPath, stack.branch)], repoPath)).trim();
    } catch (error) {
      if (!stack.head) throw error;
      this.deps.reportError(`Could not fetch ${stack.branch}; starting from its last known commit`, error);
      commit = stack.head;
    }
    if (run.role === "dev" || !stack.head) await this.taskCoordinator.setStack(taskId, { ...stack, head: commit });
    return commit;
  }

  private async landRun(runId: string, request: LandingRequest): Promise<LandingOutcome> {
    const run = this.requireRun(runId);
    const project = this.requireProject(run.projectId);
    const settings = this.repositorySettings.get(project.id);
    if (!run.worktreePath || !run.baseCommit) throw new LandingError(`Run ${runId} has no worktree to land`);
    const hasChanges = await this.deps.landingGit.commitAll(run.worktreePath, request.title, run.baseCommit);
    if (!hasChanges) return { prUrl: null, autoMerge: false, state: "local", note: "No changes to land" };
    const integrationBranch = this.integrationBranchOf(run);
    const rules = settings?.pullRequestRules;
    if (!integrationBranch && rules) {
      const changedFiles = (await runGit(["diff", "--name-only", run.baseCommit, "HEAD"], run.worktreePath)).split("\n").map((line) => line.trim()).filter(Boolean);
      const problems = metadataProblems(rules, { title: request.title, branch: request.branch, body: await readFile(request.bodyFile, "utf8"), changedFiles });
      if (problems.length > 0) throw new PullRequestRulesError(`The pull request would fail ${project.name}'s pull request checks, so it was not pushed: ${problems.join("; ")}`);
    }
    await this.deps.landingGit.pushBranch(run.worktreePath, request.branch);
    const agentHead = await runGit(["rev-parse", "HEAD"], run.worktreePath).then((output) => output.trim(), () => null);
    if (integrationBranch) {
      await this.deps.landingGit.mergeIntoBranch(run.worktreePath, integrationBranch, `Merge ${request.branch}: ${request.title}`);
      return { prUrl: null, autoMerge: false, state: "merged", note: `Merged into ${integrationBranch}` };
    }
    const task = this.findTask(run.taskId);
    const base = task?.stack && task.homeProjectId === project.id ? task.stack.branch : this.targetBranchFor(project.id, run.taskId);
    const prUrl = await this.deps.landingGit.createPullRequest(project.repoPath, { base, head: request.branch, title: request.title, bodyFile: request.bodyFile, draft: request.isDraft === true });
    if (task?.stack) return { agentHead, prUrl, autoMerge: false, state: "open", note: `Waits for ${task.stack.prUrl} to merge first` };
    const wantsAutoMerge = settings?.landing === "pr-auto-merge" && request.isAutoMergeAllowed && request.isDraft !== true;
    if (!wantsAutoMerge) {
      const note = !request.openSetupCount && settings?.landing === "pr-auto-merge" ? "High risk, or its completion criteria are not proven: waiting for a person to merge" : personWaitingNote(request.openSetupCount ?? 0);
      return { agentHead, prUrl, autoMerge: false, state: "open", note };
    }
    try {
      await this.deps.landingGit.enableAutoMerge(project.repoPath, prUrl, settings.mergeMethod);
      return { agentHead, prUrl, autoMerge: true, state: "open", note: "Merges by itself once CI passes" };
    } catch (error) {
      if (!(error instanceof LandingError)) throw error;
      return { agentHead, prUrl, autoMerge: false, state: "open", note: `Auto-merge could not be turned on: ${error.message}` };
    }
  }

  private async checkEvidenceOf(runId: string): Promise<CheckEvidence[]> {
    const events = await this.deps.runLog.read(runId);
    const results = new Map(events.flatMap((event) => (event.kind === "tool-result" ? [[event.toolUseId, event.summary] as const] : [])));
    return events.flatMap((event) => {
      if (event.kind !== "tool-call" || event.toolName !== "Bash") return [];
      const command = SHELL_COMMAND_PATTERN.exec(event.inputSummary)?.[1]?.replace(/\\(["\\])/g, "$1");
      return command ? [{ command, result: results.get(event.toolUseId) ?? "" }] : [];
    });
  }

  private async finalMessageOf(runId: string): Promise<string> {
    const events = await this.deps.runLog.read(runId);
    const result = [...events].reverse().find((event) => event.kind === "result");
    return result?.kind === "result" ? result.resultText : "";
  }

  async approveTask(taskId: string): Promise<Task> {
    const task = await this.background.track(this.taskCoordinator.approve(taskId), taskId);
    this.pumpTasks();
    return task;
  }

  archiveTasks(taskIds: readonly string[]): Promise<Task[]> {
    return this.taskCoordinator.archive(taskIds);
  }

  unarchiveTasks(taskIds: readonly string[]): Promise<Task[]> {
    return this.taskCoordinator.unarchive(taskIds);
  }

  async passTask(taskId: string): Promise<Task> {
    const task = await this.background.track(this.taskCoordinator.passStoppedTask(taskId), taskId);
    this.pumpTasks();
    return task;
  }

  async reopenTask(taskId: string, note: string): Promise<Task> {
    const task = await this.taskCoordinator.reopen(taskId, note);
    this.pumpTasks();
    return task;
  }

  async answerTask(taskId: string, note: string): Promise<Task> {
    await this.taskCoordinator.addDecision(taskId, "person", note, null);
    const [task] = await this.startTasks([taskId]);
    if (!task) throw new OrchestratorError(`Task ${taskId} did not start`);
    return task;
  }

  async rejectTask(taskId: string): Promise<Task> {
    const task = await this.taskCoordinator.reject(taskId);
    this.pumpTasks();
    return task;
  }

  async closeTaskDoneElsewhere({ taskId, closedBy, ...given }: ClosureReferenceInput & { taskId: string; closedBy: Exclude<TaskClosure["closedBy"], "agent-fleet"> }): Promise<Task> {
    const reference = parseClosureReference(given);
    const task = this.requireTask(taskId);
    this.assertNoAgentOn(task);
    this.taskCoordinator.assertCanCloseDoneElsewhere(taskId, reference);
    const { repoPath } = this.requireProject(task.homeProjectId);
    const verified = await verifyClosureReference(reference, { repoPath, branch: this.branchReceivingWorkOf(task), landingGit: this.deps.landingGit });
    this.assertNoAgentOn(task);
    const closed = await this.taskCoordinator.closeDoneElsewhere(taskId, { closedBy, reference: verified });
    this.pumpTasks();
    return closed;
  }

  private assertNoAgentOn(task: Task): void {
    if (this.hasActiveRun(task.id) || this.pulling.has(task.id)) throw new OrchestratorError(`Task "${task.title}" has an agent working on it or about to start; stop the task first`);
  }

  private hasActiveRun(taskId: string): boolean {
    return this.listRuns().some((run) => run.taskId === taskId && (run.status === "queued" || run.status === "running"));
  }

  private branchReceivingWorkOf(task: Task): string {
    return task.fixesPullRequest?.branch ?? this.findTask(task.parentId)?.integrationBranch ?? this.targetBranchFor(task.homeProjectId, task.id);
  }

  requestTaskChanges(taskId: string, note: string): Promise<Task> {
    return this.taskCoordinator.requestChanges(taskId, note);
  }

  getTaskDocuments(taskId: string): Promise<TaskDocuments> {
    return this.taskCoordinator.getDocuments(taskId);
  }

  private createTaskHost(): TaskHost {
    return {
      requireProject: (projectId) => this.requireProject(projectId),
      requireAgent: (agentId) => this.team.requireAgent(agentId),
      supervisorAgent: () => this.team.listAgents().find((agent) => agent.role === "supervise"),
      plannerAgent: () => this.team.listAgents().find((agent) => agent.role === "plan"),
      workflowFor: (task, risk) => this.workflowForTask(task, risk),
      describeDevelopersFor: (projectId) => this.describeDevelopersFor(projectId),
      finalMessageOf: (runId) => this.finalMessageOf(runId),
      maxReviewRounds: (projectId) => this.repositorySettings.get(projectId)?.reviewRounds ?? DEFAULT_REVIEW_ROUNDS,
      checkEvidenceOf: (runId) => this.checkEvidenceOf(runId),
      landsByPullRequest: (projectId) => this.landsByPullRequest(projectId),
      acceptsLocalLanding: (projectId) => !this.repositorySettings.has(projectId),
      rescuerActsOn: (projectId) => this.rescuerActsOn(projectId),
      requiresIssue: (projectId) => this.requiresIssue(projectId),
      probeOnTarget: (projectId, targetBranch, acceptance, extraCommands) => this.probeOnTarget(projectId, targetBranch, acceptance, extraCommands),
      runEventsOf: (runId) => this.deps.runLog.read(runId),
      runInHomeWorktree: (taskId, commands, timeoutMs) => this.runInHomeWorktree(taskId, commands, timeoutMs),
      landRun: (runId, request) => this.landRun(runId, request),
      compareChecks: (taskId) => this.compareChecks(taskId),
      verify: (taskId, requiredGates) => this.verifyTask(taskId, requiredGates),
      createIssue: (projectId, title, body) => this.deps.landingGit.createIssue(this.requireProject(projectId).repoPath, title, body),
      developerLogOf: (taskId) => this.developerLogOf(taskId),
      gatesOf: (projectId) => this.gatesOf(projectId),
      testAccountsOf: (projectId) => this.repositorySettings.get(projectId)?.testAccounts ?? [],
      maskSecrets: (text) => this.secrets.mask(text),
      prepareConflictResolution: (taskId) => this.prepareConflictResolution(taskId),
      dependencyContext: () => this.dependencyContext(),
      updateStack: (taskId, commitTitle) => this.stackKeeper.updateBeforeLanding(taskId, commitTitle),
      stackStandingOf: (task) => this.stackKeeper.standingOf(task),
      pullRequestState: (projectId, prUrl) => this.deps.landingGit.pullRequestState(this.requireProject(projectId).repoPath, prUrl),
      pullRequestHead: (projectId, prUrl) => this.deps.landingGit.pullRequestHead?.(this.requireProject(projectId).repoPath, prUrl) ?? Promise.resolve(null),
      pullRequestFacts: async (projectId, prUrl) => {
        if (this.isWatchedByWorker(projectId, prUrl)) return null;
        return (await this.deps.landingGit.pullRequestFacts?.(this.requireProject(projectId).repoPath, prUrl)) ?? null;
      },
      devAgentFor: (projectId) => this.team.devAgentFor(projectId),
      developerFor: (projectId) => this.team.developerFor(projectId),
      sharedSkillsOf: (projectId) => findWorkspaceOfProject(this.workspaces, projectId)?.sharedSkills ?? [],
      workspaceProjectsOf: (projectId) => this.workspaceProjectsOf(projectId),
      startTaskRun: (spec) => this.startTaskRun(spec),
      areAgentsStopped: (runIds) => this.areAgentsStopped(runIds),
      isWorktreePresent: (runId) => existsSync(join(this.worktreePathOf(this.requireRun(runId)), ".git")),
      queueResume: (runId) => void this.updateRun(runId, { status: "queued", isResumePending: true }),
      queueReplacement: (runId, reason, lastSnapshot) => this.queueReplacement(runId, reason, lastSnapshot),
      cancelQueuedRun: (runId, reason) => void this.cancelQueuedRun(runId, reason),
      startQueuedRuns: () => this.startQueuedRuns(),
      requireRun: (runId) => this.requireRun(runId),
      gatherTaskRun: async (runId) => {
        await this.gatherRun(runId);
      },
      removeRunWorktree: (runId) => this.removeRunWorktree(runId),
      computeRunDiff: (runId) => this.getRunDiff(runId),
      persist: () => this.persist(),
      notifyTask: (task) => {
        this.deps.notify({ notification: "task-updated", task });
        this.noteFixTaskChange(task.fixesPullRequest);
      },
      reportError: (message, error) => this.deps.reportError(message, error),
      summarizePlainly: async (failure) => (this.deps.summarizePlainly ? this.deps.summarizePlainly(failure) : null),
      summarizeDescription: (task) => this.summarizeMaskedDescription(task),
      summarizeCard: (card) => this.summarizeMaskedCard(card),
      antiStuckOf: (projectId) => this.antiStuckOf(projectId),
      checkEnvironment: (projectId) => this.checkEnvironment(projectId),
      snapshotRun: async (runId, ref, message) => {
        const path = this.requireRun(runId).worktreePath;
        return path && existsSync(path) ? snapshotWorktree(path, ref, message) : null;
      },
      restoreRun: async (runId, commit) => {
        const path = this.requireRun(runId).worktreePath;
        return path && existsSync(path) ? restoreSnapshot(path, commit) : [];
      },
      installInWorktree: (runId, command) => this.installInWorktree(runId, command),
      probeAcceptance: (taskId, extraCommands) => this.probeAcceptance(taskId, extraCommands ?? []),
      now: () => this.deps.now(),
      createId: () => this.deps.createId(),
    };
  }

  private antiStuckOf(projectId: string): AntiStuckSettings {
    return { ...DEFAULT_ANTI_STUCK, ...this.repositorySettings.get(projectId)?.antiStuck };
  }

  private async rerunPassingFailures(results: CheckResult[], cwd: string): Promise<CheckResult[]> {
    const delays = this.deps.checkRetryDelaysMs ?? DEFAULT_CHECK_RETRY_DELAYS_MS;
    const settled: CheckResult[] = [];
    for (const result of results) {
      let latest = result;
      for (const delay of delays) {
        if (!isFailure(latest) || classifyCheckFailure(latest) !== "transient") break;
        await new Promise((done) => setTimeout(done, delay));
        latest = await runCheck(latest.command, cwd);
      }
      settled.push(latest);
    }
    return settled;
  }

  private async checkEnvironment(projectId: string): Promise<EnvironmentCheck> {
    const project = this.requireProject(projectId);
    for (const check of this.antiStuckOf(projectId).readyChecks) {
      let latest = await runCheck(check.command, project.repoPath);
      if (!isFailure(latest)) continue;
      if (check.start) {
        startDetached(check.start, project.repoPath);
        const deadline = Date.now() + check.waitSeconds * 1000;
        while (isFailure(latest) && Date.now() < deadline) {
          await new Promise((done) => setTimeout(done, this.deps.readyPollMs ?? DEFAULT_READY_POLL_MS));
          latest = await runCheck(check.command, project.repoPath);
        }
      }
      if (isFailure(latest)) return { ok: false, detail: `\`${check.command}\` fails${check.start ? ` even after \`${check.start}\` and ${check.waitSeconds} s of waiting` : ""}: ${firstMatchingLine(latest)}` };
    }
    return { ok: true, detail: "" };
  }

  // A task that changes its dependencies must not change them for every other worktree through the
  // shared junction, so its worktree gets its own install (phase 3, 5.13).
  private async installInWorktree(runId: string, command: string): Promise<string> {
    const run = this.requireRun(runId);
    const project = this.requireProject(run.projectId);
    if (!run.worktreePath || !existsSync(run.worktreePath)) return `${project.name}: no worktree to install into.`;
    for (const linkPath of this.repositorySettings.get(project.id)?.linkPaths ?? []) {
      const target = join(run.worktreePath, linkPath);
      const stats = await lstat(target).catch(() => null);
      if (stats?.isSymbolicLink()) await rm(target, { force: true });
    }
    const result = await runCheck(command, run.worktreePath);
    return isFailure(result)
      ? `Agent Fleet tried to install the dependencies of ${project.name} in this worktree with \`${command}\`, because the last round changed them, and it failed: ${firstMatchingLine(result)}`
      : `The last round changed the dependencies of ${project.name}, so Agent Fleet installed them in this worktree with \`${command}\`; it no longer shares them with the main checkout.`;
  }

  // Runs the task's acceptance commands on the target branch before any agent works on it: one that
  // cannot run here would make every round fail, and one that already passes proves nothing (5.7).
  private async probeAcceptance(taskId: string, extraCommands: readonly string[] = []): Promise<AcceptanceProbe> {
    const task = this.findTask(taskId);
    if (!task) return { ran: false, report: "", cannotRun: null, alreadyPasses: [] };
    const fixed = task.fixesPullRequest;
    if (!fixed) return this.probeOnTarget(task.homeProjectId, task.targetBranch, task.acceptance, extraCommands);
    const { repoPath } = this.requireProject(task.homeProjectId);
    const start: ProbeStart = {
      findRef: () => runProbeStep({ step: "fetch-branch", branch: fixed.branch }, async () => (await runGit(["rev-parse", await this.deps.landingGit.fetchTarget(repoPath, fixed.branch)], repoPath)).trim()),
      prepare: (worktreePath) => runProbeStep({ step: "merge-base", branch: fixed.mergeBase ?? "" }, () => this.mergeBaseInto(worktreePath, repoPath, fixed)),
    };
    return this.probeFrom(start, task.homeProjectId, task.acceptance, extraCommands);
  }

  private async probeOnTarget(projectId: string, targetBranch: string | null, acceptanceCommands: readonly string[], extraCommands: readonly string[]): Promise<AcceptanceProbe> {
    return this.probeFrom({ findRef: () => this.targetRefFor(projectId, targetBranch), prepare: async () => undefined }, projectId, acceptanceCommands, extraCommands);
  }

  private async targetRefFor(projectId: string, targetBranch: string | null): Promise<string> {
    const { repoPath } = this.requireProject(projectId);
    const branch = targetBranch ?? this.repositorySettings.get(projectId)?.targetBranch ?? null;
    if (!branch) return "HEAD";
    await runGit(["fetch", "--quiet", "origin", branch], repoPath).catch(() => "");
    return runGit(["rev-parse", "--verify", "--quiet", `origin/${branch}`], repoPath).then((sha) => sha.trim() || "HEAD", () => "HEAD");
  }

  private async probeFrom(start: ProbeStart, projectId: string, acceptanceCommands: readonly string[], extraCommands: readonly string[]): Promise<AcceptanceProbe> {
    const commands = [...new Set([...acceptanceCommands, ...extraCommands])];
    if (commands.length === 0) return { ran: false, report: "", cannotRun: null, alreadyPasses: [] };
    const task = { acceptance: acceptanceCommands };
    const project = this.requireProject(projectId);
    const settings = this.repositorySettings.get(project.id);
    const baseRef = await start.findRef();
    const name = `probe-${this.deps.createId()}`;
    const path = runWorktreePath(project.repoPath, name);
    try {
      await runProbeStep({ step: "make-worktree", branch: baseRef }, () => this.deps.prepareWorktree(project.repoPath, name, worktreeBranchName(name), settings?.linkPaths ?? [], baseRef, settings?.setupCommands ?? []));
      await start.prepare(path);
      const results = await this.rerunPassingFailures(await runChecks(commands, path), path);
      const tracked = (await runGit(["ls-files", "-z"], path).catch(() => "")).split("\0").filter(Boolean);
      const isInRepository = (file: string) => existsSync(join(path, file)) || tracked.some((known) => isMeasured(known, [file]));
      const outcomes = new Map(results.map((result) => [result.command, probeOutcomeOf(result, (file) => existsSync(join(path, file)), isInRepository)]));
      // A script the developer will write is missing with "not found", which is no reason to stop.
      const cannotRun = (result: CheckResult) => outcomes.get(result.command)?.outcome !== "unwritten" && isFailure(result) && (result.exitCode === null || ["environment", "permission"].includes(classifyCheckFailure(result)));
      const acceptance = new Set(task.acceptance);
      const blocked = results.find((result) => acceptance.has(result.command) && cannotRun(result));
      return {
        ran: true,
        report: results.map(describeResult).join("\n"),
        cannotRun: blocked ? `The acceptance command \`${blocked.command}\` cannot run here (${classifyCheckFailure(blocked)}): ${firstMatchingLine(blocked)}` : null,
        alreadyPasses: results.filter((result) => acceptance.has(result.command) && outcomes.get(result.command)?.outcome === "passes").map((result) => result.command),
        results: results.map((result) => ({ command: result.command, ...(outcomes.get(result.command) ?? { outcome: "cannot-run" as const, detail: "" }) })),
      };
    } finally {
      await this.deps.deleteWorktree({ repoPath: project.repoPath, worktreePath: path, worktreeName: name }, true).catch((error: unknown) => this.deps.reportError(`Could not remove the probe worktree ${name}`, error));
    }
  }

  private workspaceProjectsOf(projectId: string): Project[] {
    const home = this.requireProject(projectId);
    const workspace = findWorkspaceOfProject(this.workspaces, projectId);
    if (!workspace) return [home];
    const members = workspace.repos.map((repo) => this.requireProject(repo.projectId));
    return [home, ...members.filter((project) => project.id !== home.id)];
  }

  private async startTaskRun(spec: TaskRunSpec): Promise<Run> {
    const workspace = findWorkspaceOfProject(this.workspaces, spec.projectId);
    if (workspace) await this.deps.contextFiles.assertWorkspaceContextReady(workspace);
    const id = this.deps.createId();
    const reused = spec.reuseRunId ? this.requireRun(spec.reuseRunId) : null;
    if (reused) this.updateRun(reused.id, { worktreePath: null });
    const run = createRunRecord({
      id,
      projectId: spec.projectId,
      prompt: spec.prompt,
      worktreeName: reused?.worktreeName ?? `${spec.role}-${id}`,
      baseCommit: reused?.baseCommit ?? null,
      createdAt: this.deps.now().toISOString(),
      taskId: spec.taskId,
      agentId: spec.agentId,
      instructions: spec.instructions,
      goalRounds: spec.goalRounds,
      role: spec.role,
      extraDirs: spec.extraDirs,
      model: spec.model ?? null,
      resumeSessionId: spec.resumeSessionId ?? null,
    });
    this.runs.set(id, run);
    this.deps.notify({ notification: "run-updated", run });
    await this.persist();
    this.startQueuedRuns();
    return this.requireRun(id);
  }

  private async removeRunWorktree(runId: string): Promise<void> {
    const run = this.requireRun(runId);
    if (!run.worktreePath) return;
    const project = this.requireProject(run.projectId);
    try {
      await this.deps.deleteWorktree({ repoPath: project.repoPath, worktreePath: run.worktreePath, worktreeName: run.worktreeName }, true);
      this.updateRun(runId, { worktreePath: null });
    } catch (error) {
      this.deps.reportError(`Could not remove the worktree of run ${runId}`, error);
    }
  }

  listWorkspaces(): Workspace[] {
    return [...this.workspaces];
  }

  async createWorkspace(name: string, rootPath: string): Promise<Workspace> {
    const trimmedRoot = rootPath.trim();
    if (!(await this.deps.contextFiles.isDirectory(trimmedRoot))) {
      throw new OrchestratorError(`Workspace folder ${trimmedRoot} does not exist`);
    }
    const workspace = buildWorkspace(this.deps.createId(), name, trimmedRoot, this.workspaces);
    this.workspaces = [...this.workspaces, workspace];
    await this.persist();
    return workspace;
  }

  async addWorkspaceRepo(workspaceId: string, projectId: string, role: string, hint: string): Promise<Workspace> {
    this.requireProject(projectId);
    this.workspaces = addRepoToWorkspace(this.workspaces, workspaceId, { projectId, role, hint });
    await this.persist();
    return this.requireWorkspace(workspaceId);
  }

  async getWorkspaceContext(workspaceId: string): Promise<WorkspaceContext> {
    const workspace = this.requireWorkspace(workspaceId);
    return { path: workspaceContextPath(workspace), content: await this.deps.contextFiles.readWorkspaceContext(workspace) };
  }

  async saveWorkspaceContext(workspaceId: string, content: string): Promise<WorkspaceContext> {
    const workspace = this.requireWorkspace(workspaceId);
    await this.deps.contextFiles.writeWorkspaceContext(workspace, content);
    return { path: workspaceContextPath(workspace), content };
  }

  async saveWorkspaceSkills(workspaceId: string, skills: readonly string[]): Promise<Workspace> {
    const workspace = this.requireWorkspace(workspaceId);
    const sharedSkills = [...new Set(skills)];
    await this.team.assertSkillsInstalled(sharedSkills);
    const updated: Workspace = { ...workspace, sharedSkills };
    this.workspaces = this.workspaces.map((candidate) => (candidate.id === workspaceId ? updated : candidate));
    await this.persistTeam();
    return updated;
  }

  listProjects(): Project[] {
    return [...this.projects];
  }

  listRuns(): Run[] {
    return [...this.runs.values()];
  }

  describeDaemon(): DaemonInfo {
    const { agent, autoGather, issuePollMinutes, sweep } = this.deps;
    return {
      maxConcurrentRuns: this.maxConcurrentRuns(),
      autoGather,
      issuePollMinutes,
      sweepMinutes: sweep.intervalMinutes,
      pausedUntil: this.isPaused() ? (this.pausedUntil?.toISOString() ?? null) : null,
      stuckMinutes: sweep.stuckMinutes,
      agent: { model: agent.model, allowedTools: [...agent.allowedTools], maxTurns: agent.maxTurns, maxBudgetUsd: agent.maxBudgetUsd },
      workers: this.listWorkers(),
      ...(this.deps.skillsReport ? { skills: this.deps.skillsReport } : {}),
    };
  }

  getUpdateReadiness(): UpdateReadiness {
    const activeRuns = [...this.activeRuns.keys()].map((runId) => this.requireRun(runId));
    const busyTaskIds = new Set([...activeRuns.flatMap((run) => (run.taskId ? [run.taskId] : [])), ...this.background.taskIds(), ...this.pulling]);
    return {
      daemonPid: process.pid,
      isHoldingNewWork: this.workHold.isHeld(),
      runningTasks: busyTaskIds.size,
      otherRuns: activeRuns.filter((run) => !run.taskId).length,
      isIdle: this.activeRuns.size === 0 && this.pulling.size === 0 && this.background.isEmpty(),
    };
  }

  holdNewWork(isHeld: boolean): UpdateReadiness {
    if (isHeld) this.workHold.renew();
    else this.workHold.release();
    return this.getUpdateReadiness();
  }

  getSweepReport(): SweepReport | null {
    return this.latestSweep;
  }

  runSweep(): Promise<SweepReport> {
    this.sweepInFlight ??= this.background.track(this.sweep()).finally(() => {
      this.sweepInFlight = null;
    });
    return this.sweepInFlight;
  }

  private async closeFixTasksOfSettledPullRequests(errors: string[]): Promise<SweepTaskNote[]> {
    const closed: SweepTaskNote[] = (await this.taskCoordinator.closeReplacedFixTasks()).map(({ id, title, fixesPullRequest }) => ({ taskId: id, title, note: `Không cần làm nữa: đã có task mới hơn sửa pull request ${fixesPullRequest?.url ?? ""}.` }));
    for (const task of this.taskCoordinator.fixTasksToCheck()) {
      const url = task.fixesPullRequest?.url ?? "";
      let state: PullRequestState;
      try {
        state = await this.deps.landingGit.pullRequestState(this.requireProject(task.homeProjectId).repoPath, url);
      } catch (error) {
        errors.push(`Checking ${url} for task ${shortId(task.id)} failed: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const current = this.taskCoordinator.fixTasksToCheck().find((candidate) => candidate.id === task.id);
      if (state === "OPEN" || !current) continue;
      const isOwnPullRequestClosed = state === "CLOSED" && current.landings.some((landing) => landing.prUrl === url);
      if (isOwnPullRequestClosed && current.stage === "failed" && current.isStoppedByPerson) continue;
      if (this.hasActiveRun(task.id)) await this.stopTasks([task.id]);
      if (isOwnPullRequestClosed) {
        await this.taskCoordinator.stopForClosedPullRequest(task.id, url);
        continue;
      }
      const reason = `Không cần làm nữa: pull request ${url} đã ${state === "MERGED" ? "merge" : "đóng"}, nên không còn gì để sửa trên nó.`;
      await this.taskCoordinator.closeAsObsolete(task.id, reason, url, state);
      closed.push({ taskId: task.id, title: task.title, note: reason });
    }
    return closed;
  }

  private async sweep(): Promise<SweepReport> {
    const errors: string[] = [];
    const stoppedRuns = [...this.guardStops.splice(0), ...(await this.stopStuckRuns(errors))];
    const closedTasks = await this.closeFixTasksOfSettledPullRequests(errors);
    const retriedTasks = [...closedTasks, ...this.guardRetries.splice(0), ...(await this.taskCoordinator.retryFailedTasks())];
    const stalePullRequests = await this.findStalePullRequests(errors);
    const now = this.deps.now();
    const tasks = this.taskCoordinator.listTasks();
    const report = {
      finishedAt: now.toISOString(),
      stoppedRuns,
      retriedTasks,
      blockedTasks: findBlockedTasks(tasks),
      waitingTasks: findWaitingTasks(tasks, now, WAITING_FOR_PERSON_LIMIT_MS),
      stalePullRequests,
      errors,
      outcomes: taskOutcomesOf(tasks, now),
    };
    const hasFindings = [stoppedRuns, retriedTasks, report.blockedTasks, report.waitingTasks, stalePullRequests, errors].some((items) => items.length > 0);
    this.latestSweep = { ...report, reportPath: hasFindings ? await this.writeSweepReport(report) : null };
    this.pumpTasks();
    return this.latestSweep;
  }

  // The guard beats every minute. A much longer gap means the machine slept (or the daemon was
  // frozen): the agents did nothing in it, so no clock that ends a run may count it.
  private absorbSleep(): void {
    const now = this.deps.now().getTime();
    const interval = this.deps.guardIntervalMs ?? DEFAULT_GUARD_INTERVAL_MS;
    const gap = now - this.lastBeatAt;
    this.lastBeatAt = now;
    if (interval <= 0 || gap < Math.max(interval * SLEEP_GAP_BEATS, SLEEP_GAP_MIN_MS)) return;
    const slept = gap - interval;
    for (const [runId, active] of this.activeRuns) {
      active.lastEventAt = Math.min(now, active.lastEventAt + slept);
      if (active.quietUntil > 0) active.quietUntil += slept;
      active.watchdog?.skip(slept);
      this.updateRun(runId, { sleptMs: (this.requireRun(runId).sleptMs ?? 0) + slept });
    }
  }

  private async stopStuckRuns(errors: string[]): Promise<SweepStoppedRun[]> {
    this.absorbSleep();
    const now = this.deps.now().getTime();
    const limitMs = this.deps.sweep.stuckMinutes * MS_PER_MINUTE;
    const stuck = [...this.activeRuns].filter(([, active]) => active.handle && !active.isStopRequested && now - active.lastEventAt >= limitMs && now >= active.quietUntil);
    const stopped: SweepStoppedRun[] = [];
    for (const [runId, active] of stuck) {
      const idleMinutes = Math.floor((now - active.lastEventAt) / MS_PER_MINUTE);
      const run = this.requireRun(runId);
      active.isStopRequested = true;
      if (this.isWatchedRun(run) && this.antiStuckOf(run.projectId).policy === "enforce") active.watchdogTrip = { kind: "silent", detail: `the agent showed no activity for ${idleMinutes} minutes` };
      else active.stopReason = `No activity for ${idleMinutes} minutes; stopped by the sweep`;
      try {
        await active.handle?.stop();
      } catch (error) {
        errors.push(`Stopping run ${shortId(runId)} failed: ${error instanceof Error ? error.message : String(error)}`);
        continue;
      }
      const title = this.taskCoordinator.listTasks().find((task) => task.id === run.taskId)?.title ?? summarizeForCommit(run.prompt);
      stopped.push({ runId, taskId: run.taskId, title, idleMinutes });
    }
    return stopped;
  }

  // Developer runs of a task are watched while they run; other runs (plan, review, diagnosis,
  // workers) are short and judged by their own steps.
  private isWatchedRun(run: Run): boolean {
    return run.role === "dev" && Boolean(run.taskId) && !run.resolvesRunId;
  }

  private watchdogFor(run: Run): RunWatchdog | null {
    if (!this.isWatchedRun(run)) return null;
    const settings = this.antiStuckOf(run.projectId);
    const task = run.taskId ? this.findTask(run.taskId) : undefined;
    const hours = (task?.budget ?? settings.budget).hours;
    const earlierActiveMs = run.resumedAt?.length ? activeMsOf(run, this.deps.now()) : 0;
    const wallMinutes = task ? Math.max(5, Math.floor(hours * 60 - (task.spent.activeMs + earlierActiveMs) / MS_PER_MINUTE)) : null;
    const checkCommands = [...this.gatesOf(run.projectId), ...(task?.acceptance ?? []), ...(task?.proofPlan ?? []).flatMap((proof) => (proof.command ? [proof.command] : []))];
    return new RunWatchdog({ ...settings.watchdog, wallMinutes, checkCommands }, this.deps.now().getTime());
  }

  private tripWatchdog(runId: string, trip: WatchdogTrip): void {
    const active = this.activeRuns.get(runId);
    if (!active?.handle || active.isStopRequested) return;
    const run = this.requireRun(runId);
    if (this.antiStuckOf(run.projectId).policy !== "enforce") {
      active.watchdogNoted ??= new Set();
      if (active.watchdogNoted.has(trip.kind) || !run.taskId) return;
      active.watchdogNoted.add(trip.kind);
      this.taskCoordinator.noteWatchdog(run.taskId, `would end run ${shortId(runId)} (${trip.kind}): ${trip.detail}`).catch((error: unknown) => this.deps.reportError(`Noting the watchdog of run ${runId}`, error));
      return;
    }
    active.isStopRequested = true;
    active.watchdogTrip = trip;
    const title = this.taskCoordinator.listTasks().find((task) => task.id === run.taskId)?.title ?? summarizeForCommit(run.prompt);
    this.guardStops.push({ runId, taskId: run.taskId, title, idleMinutes: 0, reason: `ended by the watchdog (${trip.kind}): ${trip.detail}` });
    this.updateRun(runId, { lastActivity: `Ending: ${trip.detail}` });
    active.handle.stop().catch((error: unknown) => this.deps.reportError(`Stopping run ${runId} for the watchdog`, error));
  }

  // The guard runs on its own timer, whether or not the sweep is on: a stuck developer is ended and
  // a task waiting to be tried again is tried, without anyone pressing anything.
  runGuard(): Promise<void> {
    this.guardInFlight ??= this.background.track(this.guard()).finally(() => {
      this.guardInFlight = null;
    });
    return this.guardInFlight;
  }

  private async noteRunsAlive(): Promise<void> {
    const now = this.deps.now();
    if (this.activeRuns.size === 0 || now.getTime() - this.lastSeenSavedAt < MIN_LAST_SEEN_GAP_MS) return;
    this.lastSeenSavedAt = now.getTime();
    for (const runId of this.activeRuns.keys()) this.updateRun(runId, { lastSeenAt: now.toISOString() });
    await this.persist();
  }

  private async guard(): Promise<void> {
    await this.noteRunsAlive();
    const errors: string[] = [];
    this.guardStops.push(...(await this.stopStuckRuns(errors)));
    for (const error of errors) this.deps.reportError(error, new Error("guard"));
    const now = this.deps.now().getTime();
    for (const [runId, active] of this.activeRuns) {
      if (!active.watchdog || !active.handle || active.isStopRequested) continue;
      const run = this.runs.get(runId);
      if (!run?.baseCommit) continue;
      const worktree = run.worktreePath ?? runWorktreePath(this.requireProject(run.projectId).repoPath, run.worktreeName);
      try {
        const back = active.watchdog.observeWorktree(hashText(await this.deps.computeWorktreeDiff(worktree, run.baseCommit)), now);
        if (back) {
          this.tripWatchdog(runId, back);
          continue;
        }
      } catch {
        // A worktree being written to may fail to read; the next tick reads it again.
      }
      const trip = active.watchdog.tick(now, now < active.quietUntil);
      if (trip) this.tripWatchdog(runId, trip);
    }
    this.guardRetries.push(...(await this.taskCoordinator.retryFailedTasks()));
    this.pumpTasks();
    if (now - this.lastPruneAt >= SNAPSHOT_PRUNE_INTERVAL_MS) {
      this.lastPruneAt = now;
      await this.pruneTaskSnapshots();
    }
  }

  // Snapshots of a task's rounds are needed while the task may still go back to one of them. Once it
  // is settled (archived, or done with no open pull request) or deleted, they only fill the repository.
  private async pruneTaskSnapshots(): Promise<void> {
    const inUse = new Set(
      this.taskCoordinator
        .listTasks()
        .filter((task) => !task.archivedAt && task.stage !== "not-needed" && (task.stage !== "done" || task.landings.some((landing) => landing.state === "open")))
        .map((task) => task.id.slice(0, 8)),
    );
    const known = new Set(this.taskCoordinator.listTasks().map((task) => task.id.slice(0, 8)));
    for (const project of this.projects.values()) {
      await pruneSnapshots(project.repoPath, (taskKey, ageMs) => (known.has(taskKey) ? !inUse.has(taskKey) : ageMs > UNKNOWN_SNAPSHOT_AGE_MS), this.deps.now().getTime()).catch((error: unknown) => this.deps.reportError(`Could not remove old snapshots of ${project.name}`, error));
    }
  }

  private runsLeftBehind(): Run[] {
    const waiting = new Set(this.taskCoordinator.listTasks().flatMap((task) => task.interruption?.runIds ?? []));
    return this.listRuns().filter((run) => run.status === "running" || (run.status === "interrupted" && waiting.has(run.id)));
  }

  private areAgentsStopped(runIds: readonly string[]): boolean {
    return !runIds.some((runId) => this.unstoppedRuns.has(runId));
  }

  private async retryEndingOrphanedAgents(): Promise<void> {
    if (this.unstoppedRuns.size === 0 || this.deps.now().getTime() - this.lastOrphanTryAt < ORPHAN_RETRY_MS) return;
    await this.endOrphanedAgents([...this.unstoppedRuns.keys()].flatMap((runId) => this.runs.get(runId) ?? []));
    await this.persist();
  }

  private async endOrphanedAgents(runs: readonly Run[]): Promise<void> {
    if (runs.length === 0) return;
    this.lastOrphanTryAt = this.deps.now().getTime();
    const scan = await this.endMarkedProcesses(runs.map((run) => run.id));
    for (const run of runs) {
      const ended = scan.ended.filter((entry) => entry.runId === run.id).map((entry) => entry.pid);
      const remaining = scan.remaining.find((entry) => entry.runId === run.id);
      const byPid = await this.endRecordedAgent(run);
      if (byPid.endedPid !== null) ended.push(byPid.endedPid);
      if (ended.length > 0) this.noteEndedOrphan(run, ended);
      const blockedPid = remaining?.pid ?? byPid.blockedPid;
      if (blockedPid === null) {
        this.unstoppedRuns.delete(run.id);
        if (run.status === "interrupted" && run.failureReason !== INTERRUPTED_REASON) this.updateRun(run.id, { failureReason: INTERRUPTED_REASON });
        continue;
      }
      const reason = `${INTERRUPTED_REASON}. Its earlier agent (process ${blockedPid}) may still be running and could not be ended, so nothing new starts in its worktree; Agent Fleet tries again every 30 seconds.`;
      this.unstoppedRuns.set(run.id, reason);
      this.updateRun(run.id, { failureReason: reason });
      this.deps.reportError(`Could not end process ${blockedPid} the previous daemon left running for run ${run.id}`, new Error("the process is still there"));
    }
  }

  private async endMarkedProcesses(runIds: readonly string[]): Promise<EndedRunProcesses> {
    const end = this.deps.endRunProcesses ?? endRunProcesses;
    const scan = await end(runIds).catch((error: unknown): EndedRunProcesses => {
      this.deps.reportError("Looking for processes the previous daemon left running failed", error);
      return { isConfirmed: false, ended: [], remaining: [] };
    });
    if (!scan.isConfirmed && scan.remaining.length === 0) this.deps.reportError("Commands that agents of the previous daemon left behind were not checked; only the agents themselves were", new Error("the process scan did not finish"));
    return scan;
  }

  private async endRecordedAgent({ pid, spawnedAt }: Run): Promise<{ endedPid: number | null; blockedPid: number | null }> {
    const isAlive = this.deps.isProcessAlive ?? isProcessAlive;
    if (!pid || !spawnedAt || !isAlive(pid)) return { endedPid: null, blockedPid: null };
    const startedAt = await (this.deps.processStartedAt ?? processStartedAt)(pid).catch(() => null);
    if (!startedAt) return { endedPid: null, blockedPid: isAlive(pid) && !this.wasBeforeBoot(spawnedAt) ? pid : null };
    if (Math.abs(startedAt.getTime() - Date.parse(spawnedAt)) > ORPHAN_START_TOLERANCE_MS) return { endedPid: null, blockedPid: null };
    await (this.deps.killProcessTree ?? killProcessTree)(pid).catch((error: unknown) => this.deps.reportError(`Ending process ${pid} failed`, error));
    for (let check = 0; check < ORPHAN_EXIT_CHECKS && isAlive(pid); check++) await delay(STOP_SETTLE_INTERVAL_MS);
    return isAlive(pid) ? { endedPid: null, blockedPid: pid } : { endedPid: pid, blockedPid: null };
  }

  private wasBeforeBoot(at: string): boolean {
    return Date.parse(at) < (this.deps.bootedAt ?? computerBootedAt)().getTime() - BOOT_TIME_TOLERANCE_MS;
  }

  private noteEndedOrphan(run: Run, pids: readonly number[]): void {
    const names = `${pids.length === 1 ? "process" : "processes"} ${pids.join(", ")}`;
    this.updateRun(run.id, { lastActivity: `Ended what the previous daemon left running (${names})` });
    this.guardStops.push({ runId: run.id, taskId: run.taskId, title: this.findTask(run.taskId)?.title ?? summarizeForCommit(run.prompt), idleMinutes: 0, reason: `the previous daemon left its agent running (${names}); ended it before the task went on` });
  }

  private async findStalePullRequests(errors: string[]): Promise<SweepPullRequest[]> {
    const now = this.deps.now();
    const stale: SweepPullRequest[] = [];
    for (const task of this.taskCoordinator.listTasks()) {
      if (task.stage === "not-needed") continue;
      for (const landing of task.landings) {
        if (landing.state !== "open" || !landing.prUrl) continue;
        try {
          const details = await this.deps.landingGit.pullRequestDetails(this.requireProject(landing.projectId).repoPath, landing.prUrl);
          const ageHours = hoursBetween(details.createdAt, now);
          if (details.checks === "failing" || ageHours >= STALE_PULL_REQUEST_HOURS) stale.push({ taskId: task.id, title: task.title, prUrl: landing.prUrl, ageHours, checks: details.checks });
        } catch (error) {
          errors.push(`Checking ${landing.prUrl} failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
    return stale;
  }

  private async writeSweepReport(report: Omit<SweepReport, "reportPath">): Promise<string | null> {
    const reportPath = join(this.deps.sweep.reportsDir, `${report.finishedAt.replace(/[:.]/g, "-")}.md`);
    try {
      await mkdir(this.deps.sweep.reportsDir, { recursive: true });
      await writeFile(reportPath, renderSweepReport(report), "utf8");
      return reportPath;
    } catch (error) {
      this.deps.reportError(`Writing the sweep report ${reportPath} failed`, error);
      return null;
    }
  }

  private maxConcurrentRuns(): number {
    return this.maxConcurrentRunsOverride ?? this.deps.maxConcurrentRuns;
  }

  async setMaxConcurrentRuns(count: number): Promise<DaemonInfo> {
    if (!Number.isInteger(count) || count < MIN_CONCURRENT_RUNS || count > MAX_CONCURRENT_RUNS) {
      throw new OrchestratorError(`Agents at once must be a whole number from ${MIN_CONCURRENT_RUNS} to ${MAX_CONCURRENT_RUNS}, got ${count}`);
    }
    this.maxConcurrentRunsOverride = count;
    await this.persist();
    this.startQueuedRuns();
    this.pumpTasks();
    return this.describeDaemon();
  }

  async getStorageUsage(): Promise<StorageUsage> {
    const sizes = await this.deps.storage.sizes();
    const finishedTaskCount = this.taskCoordinator.listTasks().filter((task) => FINISHED_TASK_STAGES.has(task.stage)).length;
    return { ...sizes, finishedTaskCount, leftoverWorktreeCount: this.findLeftoverWorktreeRuns().length };
  }

  async deleteTask(taskId: string): Promise<{ deleted: true }> {
    const task = this.taskCoordinator.listTasks().find((candidate) => candidate.id === taskId);
    if (!task) throw new OrchestratorError(`Task ${taskId} does not exist`);
    const blocker = this.reasonTaskCannotBeDeleted(task);
    if (blocker) throw new OrchestratorError(blocker);
    const taskRuns = this.listRuns().filter((candidate) => candidate.taskId === taskId);
    for (const run of taskRuns) {
      await this.removeLeftoverWorktree(run);
      await this.deps.storage.removeRunFiles(run.id);
      this.runs.delete(run.id);
    }
    this.taskCoordinator.removeTask(taskId);
    await this.deps.storage.removeTaskFiles(taskId);
    await this.persist();
    this.deps.notify({ notification: "task-deleted", taskId, runIds: taskRuns.map((run) => run.id) });
    this.noteFixTaskChange(task.fixesPullRequest);
    return { deleted: true };
  }

  async clearStorage(target: StorageTarget): Promise<StorageClearResult> {
    if (target === "sweep-reports") return { removed: await this.deps.storage.clearSweepReports(), skipped: [] };
    if (target === "daemon-log") {
      await this.deps.storage.clearDaemonLog();
      return { removed: 1, skipped: [] };
    }
    if (target === "leftover-worktrees") {
      const runs = this.findLeftoverWorktreeRuns();
      for (const run of runs) await this.removeLeftoverWorktree(run);
      await this.persist();
      return { removed: runs.length, skipped: [] };
    }
    const finished = this.taskCoordinator.listTasks().filter((task) => FINISHED_TASK_STAGES.has(task.stage));
    const skipped: string[] = [];
    let removed = 0;
    for (const task of finished) {
      const blocker = this.reasonTaskCannotBeDeleted(task);
      if (blocker) {
        skipped.push(`${task.title}: ${blocker}`);
        continue;
      }
      await this.deleteTask(task.id);
      removed++;
    }
    return { removed, skipped };
  }

  private reasonTaskCannotBeDeleted(task: Task): string | null {
    if (!DELETABLE_TASK_STAGES.has(task.stage)) return `Task "${task.title}" is ${task.stage}; wait for it to finish or reject it first`;
    if (this.listRuns().some((run) => run.taskId === task.id && (run.status === "queued" || run.status === "running"))) return `Task "${task.title}" still has a running agent`;
    const dependents = this.taskCoordinator.listTasks().filter((candidate) => candidate.dependsOn.includes(task.id) && !FINISHED_TASK_STAGES.has(candidate.stage));
    if (dependents.length > 0) return `Unfinished tasks depend on "${task.title}": ${dependents.map((dependent) => dependent.title).join(", ")}`;
    return null;
  }

  private findLeftoverWorktreeRuns(): Run[] {
    const tasks = new Map(this.taskCoordinator.listTasks().map((task) => [task.id, task]));
    const isCurrentRunOf = (task: Task, runId: string) =>
      [...task.planRunIds, ...task.devRunIds, ...task.fixRunIds, task.reviewRunId, task.codeReviewRunId, task.recovery?.runId, task.checkRunId].includes(runId);
    const needsItsWorktree = (run: Run) => {
      if (run.status === "queued" || run.status === "running") return true;
      const task = tasks.get(run.taskId ?? "");
      return task !== undefined && !FINISHED_TASK_STAGES.has(task.stage) && isCurrentRunOf(task, run.id);
    };
    const runs = this.listRuns();
    const neededWorktrees = new Set(runs.filter(needsItsWorktree).map(worktreeKeyOf));
    return runs.filter((run) => run.taskId && !neededWorktrees.has(worktreeKeyOf(run)) && existsSync(this.worktreePathOf(run)));
  }

  private worktreePathOf(run: Run): string {
    return run.worktreePath ?? runWorktreePath(this.requireProject(run.projectId).repoPath, run.worktreeName);
  }

  private async removeLeftoverWorktree(run: Run): Promise<void> {
    const worktreePath = this.worktreePathOf(run);
    if (!existsSync(worktreePath)) return;
    const project = this.requireProject(run.projectId);
    await this.deps.deleteWorktree({ repoPath: project.repoPath, worktreePath, worktreeName: run.worktreeName }, true);
    if (this.runs.has(run.id)) this.updateRun(run.id, { worktreePath: null });
  }

  getRunEvents(runId: string): Promise<RunEvent[]> {
    this.requireRun(runId);
    return this.deps.runLog.read(runId);
  }

  async getRunDiff(runId: string): Promise<string> {
    const { worktreePath, baseCommit } = this.requireRun(runId);
    if (!worktreePath || !baseCommit) throw new OrchestratorError(`Run ${runId} has no worktree yet`);
    return this.deps.computeWorktreeDiff(worktreePath, baseCommit);
  }

  async mergeRun(runId: string): Promise<Run> {
    const run = this.requireRun(runId);
    if (run.status === "queued" || run.status === "running") {
      throw new OrchestratorError(`Run ${runId} is ${run.status}; wait for it to finish before gathering it`);
    }
    if (run.mergeState === "merged") throw new OrchestratorError(`Run ${runId} is already gathered into ${run.mergedInto}`);
    if (run.mergeState === "waiting" || run.mergeState === "resolving") {
      throw new OrchestratorError(`Run ${runId} is already being gathered`);
    }
    if (!run.worktreePath) throw new OrchestratorError(`Run ${runId} has no worktree to gather`);
    void this.background.track(this.gatherRun(runId).catch((error: unknown) => this.reportGatherFailure(runId, error)));
    return this.requireRun(runId);
  }

  private gatherRun(runId: string): Promise<RunMergeResult> {
    const project = this.requireProject(this.requireRun(runId).projectId);
    this.updateRun(runId, { mergeState: "waiting", mergeNote: "Waiting for its turn to be gathered" });
    return this.runAfterPreviousMerge(project.repoPath, () => this.gatherRunNow(runId));
  }

  private async gatherRunNow(runId: string): Promise<RunMergeResult> {
    const run = this.requireRun(runId);
    const project = this.requireProject(run.projectId);
    if (!run.worktreePath) throw new OrchestratorError(`Run ${runId} has no worktree to gather`);

    const result = await this.deps.gather.mergeRun({
      repoPath: project.repoPath,
      worktreePath: run.worktreePath,
      worktreeName: run.worktreeName,
      summary: summarizeForCommit(run.prompt),
      branchStamp: branchStampFrom(this.deps.now()),
    });
    if (result.outcome === "conflict") {
      await this.resolveConflict(run, project, result.conflictedFiles, result.integrationBranch);
      return result;
    }
    const note = result.outcome === "merged" ? `Gathered into ${result.integrationBranch}` : `Already in ${result.integrationBranch}; nothing to add`;
    await this.markGathered(runId, result.integrationBranch, note);
    return result;
  }

  private async resolveConflict(original: Run, project: Project, conflictedFiles: readonly string[], gatherBranch: string): Promise<void> {
    const resolverId = this.deps.createId();
    const resolverName = `resolve-${resolverId}`;
    const workspace = await this.deps.gather.prepareResolution(project.repoPath, original.worktreeName, resolverName);
    const resolver = createRunRecord({
      id: resolverId,
      projectId: project.id,
      prompt: buildResolverPrompt(original, workspace.conflictedFiles.length > 0 ? workspace.conflictedFiles : conflictedFiles, gatherBranch),
      worktreeName: resolverName,
      createdAt: this.deps.now().toISOString(),
      baseCommit: workspace.baseCommit,
      worktreePath: workspace.worktreePath,
      resolvesRunId: original.id,
    });
    this.runs.set(resolverId, resolver);
    this.deps.notify({ notification: "run-updated", run: resolver });

    if (workspace.conflictedFiles.length === 0) {
      this.updateRun(resolverId, { status: "succeeded", finishedAt: this.deps.now().toISOString() });
      await this.completeResolutionRun(resolverId);
      return;
    }

    this.updateRun(original.id, {
      mergeState: "resolving",
      mergeNote: `Conflicts with ${gatherBranch} in ${conflictedFiles.join(", ")}; run ${shortId(resolverId)} is resolving them`,
    });
    await this.persist();
    const resolutionFinished = new Promise<void>((resolve) => this.pendingResolutions.set(resolverId, resolve));
    this.startQueuedRuns();
    await resolutionFinished;
  }

  private async completeResolutionRun(resolverId: string): Promise<void> {
    try {
      const resolver = this.requireRun(resolverId);
      const originalId = resolver.resolvesRunId ?? "";
      const original = this.requireRun(originalId);
      const project = this.requireProject(resolver.projectId);

      if (resolver.status !== "succeeded") {
        this.markNeedsYou(originalId, `Resolving run ${shortId(resolverId)} ended as ${resolver.status}; both worktrees are kept for you`);
        return;
      }
      const completion = await this.deps.gather.completeResolution(project.repoPath, resolver.worktreeName, summarizeForCommit(original.prompt));
      if (completion.outcome === "markers-remain") {
        const note = `Conflict markers remain in ${completion.files.join(", ")} after run ${shortId(resolverId)}; both worktrees are kept for you`;
        this.markNeedsYou(originalId, note);
        this.markNeedsYou(resolverId, note);
        return;
      }
      const explanation = await this.readResolverExplanation(resolverId);
      await this.markGathered(resolverId, completion.gatherBranch, `Resolved the conflicts of run ${shortId(originalId)}`);
      await this.markGathered(
        originalId,
        completion.gatherBranch,
        `Gathered into ${completion.gatherBranch} after run ${shortId(resolverId)} resolved conflicts. Resolver: ${explanation}`,
      );
    } finally {
      this.releaseResolution(resolverId);
    }
  }

  private async readResolverExplanation(resolverId: string): Promise<string> {
    const events = await this.deps.runLog.read(resolverId);
    const result = events.findLast((event) => event.kind === "result");
    const text = result?.kind === "result" ? result.resultText.replace(/\s+/g, " ").trim() : "";
    if (!text) return "no explanation given";
    return text.length <= RESOLVER_EXPLANATION_LENGTH ? text : `${text.slice(0, RESOLVER_EXPLANATION_LENGTH)}…`;
  }

  private releaseResolution(resolverId: string): void {
    const release = this.pendingResolutions.get(resolverId);
    this.pendingResolutions.delete(resolverId);
    release?.();
  }

  private async markGathered(runId: string, gatherBranch: string, note: string): Promise<void> {
    this.updateRun(runId, { mergedInto: gatherBranch, mergeState: "merged", mergeNote: note });
    await this.removeWorktreeAfterGather(runId);
    await this.persist();
  }

  private async removeWorktreeAfterGather(runId: string): Promise<void> {
    const run = this.requireRun(runId);
    if (!run.worktreePath) return;
    const project = this.requireProject(run.projectId);
    try {
      await this.deps.deleteWorktree({ repoPath: project.repoPath, worktreePath: run.worktreePath, worktreeName: run.worktreeName }, true);
      this.updateRun(runId, { worktreePath: null });
    } catch (error) {
      this.deps.reportError(`Run ${runId} was gathered but its worktree could not be removed`, error);
      this.updateRun(runId, { mergeNote: `${run.mergeNote ?? "Gathered"}; its worktree could not be removed` });
    }
  }

  private markNeedsYou(runId: string, note: string): void {
    this.updateRun(runId, { mergeState: "needs-you", mergeNote: note });
    this.persist().catch((error: unknown) => this.deps.reportError(`Failed to save state for run ${runId}`, error));
  }

  private runAfterPreviousMerge<T>(repoPath: string, merge: () => Promise<T>): Promise<T> {
    const previous = this.mergeQueueByRepo.get(repoPath) ?? Promise.resolve();
    const next = previous.then(merge, merge);
    const continueQueueEvenIfThisMergeFailed = () => undefined;
    this.mergeQueueByRepo.set(repoPath, next.then(continueQueueEvenIfThisMergeFailed, continueQueueEvenIfThisMergeFailed));
    return next;
  }

  async deleteRunWorktree(runId: string, isUnmergedBranchConfirmed: boolean): Promise<WorktreeDeletionResult> {
    const run = this.requireRun(runId);
    if (run.status === "queued" || run.status === "running") {
      throw new OrchestratorError(`Run ${runId} is ${run.status}; stop it before deleting its worktree`);
    }
    if (!run.worktreePath) throw new OrchestratorError(`Run ${runId} has no worktree to delete`);

    const project = this.requireProject(run.projectId);
    const result = await this.deps.deleteWorktree(
      { repoPath: project.repoPath, worktreePath: run.worktreePath, worktreeName: run.worktreeName },
      isUnmergedBranchConfirmed,
    );
    if (result.outcome === "deleted") {
      this.updateRun(runId, { worktreePath: null });
      await this.persist();
    }
    return result;
  }

  async addProject(repoPath: string): Promise<Project> {
    const requestedPath = repoPath.trim();
    if (!requestedPath) throw new OrchestratorError("Repository path is required");

    const repoRoot = await this.resolveRepoRoot(requestedPath);
    const existing = this.projects.find((project) => isSameRepoPath(project.repoPath, repoRoot));
    if (existing) return existing;

    const project: Project = { id: this.deps.createId(), name: basename(repoRoot), repoPath: repoRoot };
    this.projects.push(project);
    await this.persist();
    return project;
  }

  async createRun(projectId: string, prompt: string): Promise<Run> {
    this.requireProject(projectId);
    const trimmedPrompt = prompt.trim();
    if (!trimmedPrompt) throw new OrchestratorError("Prompt is required");
    if (trimmedPrompt.length > MAX_PROMPT_LENGTH) {
      throw new OrchestratorError(`Prompt is ${trimmedPrompt.length} characters; the limit is ${MAX_PROMPT_LENGTH}`);
    }
    const workspace = findWorkspaceOfProject(this.workspaces, projectId);
    if (workspace) await this.deps.contextFiles.assertWorkspaceContextReady(workspace);

    const id = this.deps.createId();
    const run = createRunRecord({ id, projectId, prompt: trimmedPrompt, worktreeName: `run-${id}`, createdAt: this.deps.now().toISOString() });
    this.runs.set(id, run);
    this.deps.notify({ notification: "run-updated", run });
    await this.persist();
    this.startQueuedRuns();
    return this.requireRun(id);
  }

  async stopAgentsForShutdown(): Promise<number> {
    this.isShuttingDown = true;
    const running = [...this.activeRuns.values()].filter((active) => active.handle);
    const lastSeenAt = this.deps.now().toISOString();
    for (const runId of this.activeRuns.keys()) this.updateRun(runId, { lastSeenAt });
    const stopping = Promise.allSettled(running.map((active) => active.handle?.stop()));
    await this.persist();
    await stopping;
    await this.persist();
    return running.length;
  }

  private cancelQueuedRun(runId: string, failureReason: string | null): Run {
    const { isResumePending, finishedAt } = this.requireRun(runId);
    return this.updateRun(runId, { status: "stopped", isResumePending: false, finishedAt: isResumePending ? finishedAt : this.deps.now().toISOString(), ...(failureReason ? { failureReason } : {}) });
  }

  async stopRun(runId: string): Promise<Run> {
    const run = this.requireRun(runId);

    if (run.status === "queued") {
      const stopped = this.cancelQueuedRun(runId, null);
      await this.persist();
      return stopped;
    }

    const active = this.activeRuns.get(runId);
    if (run.status !== "running" || !active) {
      throw new OrchestratorError(`Run ${runId} is ${run.status} and cannot be stopped`);
    }

    active.isStopRequested = true;
    this.updateRun(runId, { stopRequestedAt: this.deps.now().toISOString() });
    await this.persist();
    if (active.handle) await active.handle.stop();
    return this.requireRun(runId);
  }

  private async resolveRepoRoot(path: string): Promise<string> {
    try {
      return await this.deps.git.resolveRepoRoot(path);
    } catch (error) {
      throw new OrchestratorError(`${path} is not a git repository`, { cause: error });
    }
  }

  private async markActiveRunsInterrupted(): Promise<string[]> {
    const runsLeftRunning = this.listRuns().filter((run) => run.status === "running");
    const gathersLeftHalfway = this.listRuns().filter((run) => run.mergeState === "waiting" || run.mergeState === "resolving");
    if (runsLeftRunning.length === 0 && gathersLeftHalfway.length === 0) return [];

    for (const run of runsLeftRunning) {
      const finishedAt = run.lastSeenAt ?? run.spawnedAt ?? run.startedAt ?? this.deps.now().toISOString();
      const unstopped = this.unstoppedRuns.get(run.id);
      const end = run.stopRequestedAt ? { status: "stopped" as const, failureReason: null } : { status: "interrupted" as const, failureReason: unstopped ?? INTERRUPTED_REASON };
      this.updateRun(run.id, { ...end, finishedAt });
    }
    for (const run of gathersLeftHalfway) {
      this.updateRun(run.id, { mergeState: "needs-you", mergeNote: GATHER_LOST_REASON });
    }
    return runsLeftRunning.map((run) => run.id);
  }

  private isNewWorkBlocked(): boolean {
    return this.isShuttingDown || this.workHold.isHeld();
  }

  private isPaused(): boolean {
    return this.pausedUntil !== null && this.pausedUntil.getTime() > this.deps.now().getTime();
  }

  // After the owner adds credit, agents need not wait for the reset time Claude gave. If the limit
  // is still there, the next run reports it again and the pause comes back with the new time.
  async resumeAfterUsageLimit(): Promise<DaemonInfo> {
    this.pausedUntil = null;
    await this.persist();
    this.pumpTasks();
    return this.describeDaemon();
  }

  private pauseForUsageLimit(resetAt: Date): void {
    if (this.pausedUntil && this.pausedUntil.getTime() >= resetAt.getTime()) return;
    this.pausedUntil = resetAt;
    this.deps.reportError(`Claude usage limit reached; agents wait until ${resetAt.toISOString()}`, new Error("usage limit"));
  }

  // Task runs and worker runs (the PR Reviewer Worker's reviews) have separate pools: a worker
  // never takes a task's slot, and the worker's own limit is its "parallel reviews" setting.
  private startQueuedRuns(): void {
    if (this.isPaused() || this.isShuttingDown) return;
    const isWorkerRun = (runId: string) => this.runs.get(runId)?.role === "pr-review";
    let taskRuns = [...this.activeRuns.keys()].filter((runId) => !isWorkerRun(runId)).length;
    let workerRuns = this.activeRuns.size - taskRuns;
    const workerLimit = this.pullRequestReviewerSettings()?.maxParallelReviews ?? 1;
    for (const run of this.runs.values()) {
      if (run.status !== "queued") continue;
      if (this.workHold.isHeld() && !run.resolvesRunId) continue;
      if (this.isWorktreeInUse(run) || this.findTask(run.taskId)?.interruption) continue;
      if (run.role === "pr-review") {
        if (workerRuns >= workerLimit) continue;
        workerRuns += 1;
      } else {
        if (taskRuns >= this.maxConcurrentRuns()) continue;
        taskRuns += 1;
      }
      this.launchRun(run.id);
    }
  }

  private isWorktreeInUse({ projectId, worktreeName }: Run): boolean {
    return [...this.activeRuns.keys(), ...this.unstoppedRuns.keys()].some((runId) => {
      const other = this.runs.get(runId);
      return other?.projectId === projectId && other.worktreeName === worktreeName;
    });
  }

  private launchRun(runId: string): void {
    const run = this.requireRun(runId);
    const now = this.deps.now();
    const isResumed = run.isResumePending === true;
    const beginning: Partial<Run> = isResumed
      ? { startedAt: run.startedAt ?? now.toISOString(), sleptMs: (run.sleptMs ?? 0) + downtimeMs(run, now), finishedAt: null, failureReason: null, resumedAt: [...(run.resumedAt ?? []), now.toISOString()], isResumePending: false, pid: null, spawnedAt: null }
      : { startedAt: now.toISOString() };
    this.activeRuns.set(runId, { handle: null, isStopRequested: false, reportedResult: null, isGoalArmed: false, goalVerdict: null, lastEventAt: now.getTime(), quietUntil: 0, stopReason: null, usageLimitResetAt: null, isResumed, hasSessionStarted: false, cost: new RunCost(run.totalCostUsd ?? 0) });
    this.updateRun(runId, { ...beginning, status: "running", lastSeenAt: now.toISOString() });
    const execution = this.executeRun(runId).catch((error: unknown) => this.failRunAfterError(runId, error));
    void this.background.track(execution, this.requireRun(runId).taskId);
  }

  private async prepareWorktreeOf(runId: string): Promise<void> {
    const run = this.requireRun(runId);
    const project = this.requireProject(run.projectId);
    const settings = this.repositorySettings.get(project.id);
    const usesPullRequests = Boolean(run.taskId) && !run.resolvesRunId && (settings?.landing ?? "local") !== "local";
    const isPullRequestReview = run.role === "pr-review";
    let startCommit = run.baseCommit;
    const isIntegrationRun = Boolean(this.findTask(run.taskId)?.integrationBranch);
    if (usesPullRequests && (!run.baseCommit || isIntegrationRun)) {
      const base = await this.pullRequestBase(run, project.repoPath);
      if (!run.baseCommit) this.updateRun(runId, { baseCommit: base.baseCommit });
      startCommit = base.startCommit;
    }
    if (!this.requireRun(runId).baseCommit) this.updateRun(runId, { baseCommit: await this.deps.git.readHeadCommit(project.repoPath) });
    if (run.resolvesRunId || this.requireActiveRun(runId).isStopRequested) return;

    const continuesInItsWorktree = Boolean(run.replacesRunId) && existsSync(runWorktreePath(project.repoPath, run.worktreeName));
    try {
      const startsAtBase = usesPullRequests || isPullRequestReview || Boolean(run.restoreCommit);
      const baseRef = startsAtBase ? (startCommit ?? this.requireRun(runId).baseCommit ?? "HEAD") : "HEAD";
      const setupCommands = isPullRequestReview ? [] : (settings?.setupCommands ?? []);
      await this.deps.prepareWorktree(project.repoPath, run.worktreeName, worktreeBranchName(run.worktreeName), settings?.linkPaths ?? [], baseRef, setupCommands);
      if (continuesInItsWorktree) return;
      await this.mergeBaseForConflictTask(run, project.repoPath);
      if (run.restoreCommit) await restoreSnapshot(runWorktreePath(project.repoPath, run.worktreeName), run.restoreCommit);
    } catch (error) {
      if (error instanceof WorktreePrepError) throw new OrchestratorError(`Could not prepare the worktree: ${error.message}`);
      throw error;
    }
  }

  private async endWhenStoppedBeforeStart(runId: string): Promise<boolean> {
    if (!this.requireActiveRun(runId).isStopRequested) return false;
    await this.finishRun(runId, { outcome: "exited", exitCode: null, stderrTail: "" });
    return true;
  }

  private async executeRun(runId: string): Promise<void> {
    const active = this.requireActiveRun(runId);
    if (!active.isResumed) await this.prepareWorktreeOf(runId);
    const run = this.requireRun(runId);
    const project = this.requireProject(run.projectId);
    const workspace = findWorkspaceOfProject(this.workspaces, project.id);
    if (await this.endWhenStoppedBeforeStart(runId)) return;
    await this.refreshSecrets();
    const contextFile = await this.deps.contextFiles.prepareRunContext(runId, workspace, project, run.instructions);
    if (this.isShuttingDown) return;
    await this.persist();
    if (await this.endWhenStoppedBeforeStart(runId)) return;
    if (this.isShuttingDown) return;

    const { agent } = this.deps;
    const profile = this.team.listAgents().find((candidate) => candidate.id === run.agentId);
    const model = run.model ?? ROLE_MODELS[run.role] ?? profile?.model ?? agent.model;
    const bashRules = bashRulesFor(profile?.commandAllowlist ?? []);
    const resumeSessionId = active.isResumed ? run.sessionId : run.resumeSessionId;
    const resumePrompt = active.isResumed ? resumePromptOf(run.prompt) : null;
    const goalRounds = active.isResumed ? remainingGoalRounds(run) : run.goalRounds;
    active.isGoalArmed = resumePrompt !== null && run.goalRounds !== null && !resumePrompt.sendsGoal;
    const args = buildClaudeArgs({
      worktreeName: run.worktreeName,
      allowedTools: [...(ROLE_TOOLS[run.role] ?? agent.allowedTools), ...bashRules.allowed],
      deniedTools: bashRules.denied,
      addDirs: run.extraDirs,
      claudeMdExcludes: [...(workspace?.claudeMdExcludes ?? []), join(project.repoPath, "CLAUDE.md"), join(project.repoPath, ".claude", "CLAUDE.md")],
      maxTurns: this.isWatchedRun(run) ? (this.antiStuckOf(project.id).watchdog.maxTurns ?? agent.maxTurns) : agent.maxTurns,
      maxBudgetUsd: remainingBudgetUsd(agent.maxBudgetUsd, run.totalCostUsd ?? 0),
      ...(model ? { model } : {}),
      ...(resumeSessionId ? { resumeSessionId } : {}),
      ...(contextFile ? { appendSystemPromptFile: contextFile } : {}),
    });
    active.handle = this.deps.startRun({
      executable: agent.executable,
      args,
      cwd: runWorktreePath(project.repoPath, run.worktreeName),
      prompt: resumePrompt?.text ?? run.prompt,
      env: { ...UTF8_ENV, [RUN_ID_ENV]: runId, ...(goalRounds === null ? {} : { [GOAL_ROUND_CAP_ENV]: String(goalRounds) }) },
      onEvent: (event) => this.recordEvent(runId, event),
      onUsage: (usage) => this.recordUsage(runId, usage),
    });
    active.watchdog = this.watchdogFor(this.requireRun(runId));
    if (active.handle.pid !== undefined) {
      this.updateRun(runId, { pid: active.handle.pid, spawnedAt: this.deps.now().toISOString() });
      await this.persist();
    }

    await this.finishRun(runId, await active.handle.finished);
  }

  private async refreshSecrets(): Promise<void> {
    this.secrets.replace(await this.readSecretsOf((linkPaths) => linkPaths));
  }

  private async readSecretsOf(envFilesOf: (linkPaths: readonly string[]) => readonly string[]): Promise<string[]> {
    const values: string[] = [];
    for (const project of this.projects) {
      values.push(...(await readLinkedEnvValues(project.repoPath, envFilesOf(this.repositorySettings.get(project.id)?.linkPaths ?? []))));
    }
    return values;
  }

  private recordUsage(runId: string, usage: MessageUsage): void {
    const active = this.activeRuns.get(runId);
    if (!active) return;
    active.cost.addUsage(usage);
    const totalCostUsd = active.cost.totalUsd();
    if (totalCostUsd !== (this.requireRun(runId).totalCostUsd ?? 0)) this.updateRun(runId, { totalCostUsd });
    if (!usage.isComplete) return;
    this.persist().catch((error: unknown) => this.deps.reportError(`Failed to save the cost of run ${runId}`, error));
  }

  private recordEvent(runId: string, rawEvent: RunEvent): void {
    const event = this.secrets.maskStrings(rawEvent);
    this.deps.runLog.append(runId, event);
    const activeRun = this.activeRuns.get(runId);
    if (activeRun) {
      const now = this.deps.now().getTime();
      activeRun.lastEventAt = now;
      const quietWaitMs = quietWaitMsOf(event);
      if (quietWaitMs > 0) activeRun.quietUntil = Math.max(activeRun.quietUntil, now + quietWaitMs);
      const trip = activeRun.watchdog?.observe(event, now);
      if (trip) this.tripWatchdog(runId, trip);
    }
    this.deps.notify({ notification: "run-event", runId, event });

    const activity = describeRunActivity(event);
    const patch: Partial<Run> = activity ? { lastActivity: activity } : {};

    if (event.kind === "session-started") {
      if (activeRun) activeRun.hasSessionStarted = true;
      this.updateRun(runId, { ...patch, sessionId: event.sessionId, worktreePath: event.cwd, modelUsed: event.model, lastSeenAt: this.deps.now().toISOString() });
      this.persist().catch((error: unknown) => this.deps.reportError(`Failed to save state for run ${runId}`, error));
      return;
    }
    if (event.kind === "permission-denied") {
      this.updateRun(runId, { ...patch, permissionDenialCount: this.requireRun(runId).permissionDenialCount + 1 });
      return;
    }
    if (event.kind === "assistant-text" && event.text.trimStart().startsWith(GOAL_ARMED_PREFIX)) {
      this.requireActiveRun(runId).isGoalArmed = true;
    }
    if (event.kind === "goal-feedback") {
      const previous = this.requireRun(runId).goalFeedback;
      this.updateRun(runId, { ...patch, goalFeedbackCount: this.requireRun(runId).goalFeedbackCount + 1, goalFeedback: event.text });
      if (isSameGoalFeedback(previous, event.text)) this.endRepeatedGoal(runId, event.text);
      return;
    }
    if (event.kind === "goal-gave-up") {
      this.updateRun(runId, { ...patch, goalOutcome: "not-met" });
      return;
    }
    if (event.kind === "result") {
      const active = this.requireActiveRun(runId);
      active.reportedResult = { isError: event.isError, subtype: event.subtype };
      active.goalVerdict = readGoalVerdict(event.resultText);
      if (event.isError && isUsageLimitMessage(event.resultText)) active.usageLimitResetAt = usageLimitResetAt(event.resultText, this.deps.now());
      active.cost.settle(event.totalCostUsd);
      this.updateRun(runId, { ...patch, totalCostUsd: active.cost.totalUsd(), sessionId: event.sessionId });
      return;
    }
    if (activity) this.updateRun(runId, patch);
  }

  // Another round on a gap the developer could not close last round only spends money; stop the
  // loop and let the task's recovery (diagnosis, then the Task Rescue Worker) decide.
  private endRepeatedGoal(runId: string, feedback: string): void {
    const active = this.activeRuns.get(runId);
    if (!active?.handle || active.isStopRequested) return;
    active.isStopRequested = true;
    active.isGoalRepeated = true;
    this.updateRun(runId, { goalOutcome: "not-met", goalFeedback: `${feedback}\nThe goal check named the same gap two rounds in a row, so Agent Fleet stopped the loop instead of trying again.` });
    active.handle.stop().catch((error: unknown) => this.deps.reportError(`Stopping run ${runId} after a repeated goal check failed`, error));
  }

  private wasCutOffByShutdown(active: ActiveRun, exit: ClaudeRunExit): boolean {
    const hasOwnReasonToEnd = active.isStopRequested || active.usageLimitResetAt !== null;
    return this.isShuttingDown && !hasOwnReasonToEnd && classifyRunOutcome(exit, false, active.reportedResult).status === "failed";
  }

  private async finishRun(runId: string, exit: ClaudeRunExit): Promise<void> {
    const active = this.requireActiveRun(runId);
    this.activeRuns.delete(runId);
    await this.deps.runLog.close(runId);
    if (this.wasCutOffByShutdown(active, exit)) return;

    const limitResetAt = active.usageLimitResetAt;
    if (limitResetAt) this.pauseForUsageLimit(limitResetAt);
    const run = this.requireRun(runId);
    if (!limitResetAt && !active.watchdogTrip && active.reportedResult?.subtype === "error_max_turns" && this.isWatchedRun(run) && this.antiStuckOf(run.projectId).policy === "enforce") {
      active.watchdogTrip = { kind: "run-cap", detail: `the run used all ${this.antiStuckOf(run.projectId).watchdog.maxTurns ?? this.deps.agent.maxTurns ?? "its"} turns one run may take` };
    }
    const trip = limitResetAt ? null : (active.watchdogTrip ?? null);
    if (trip) {
      // A stuck developer is not a failed task: the run ends as a round without progress and the
      // task goes on, judged and laddered like any other round, with a new session.
      this.updateRun(runId, { status: "succeeded", failureReason: null, watchdog: trip, lastActivity: `Ended by the watchdog: ${trip.detail}`, finishedAt: this.deps.now().toISOString() });
      await this.persist();
      this.startQueuedRuns();
      this.continueGathering(runId);
      return;
    }
    const outcome = limitResetAt
      ? { status: "failed" as const, failureReason: `Claude usage limit reached; agents wait until ${limitResetAt.toLocaleTimeString()}` }
      : active.stopReason
        ? { status: "failed" as const, failureReason: active.stopReason }
        : active.isGoalRepeated
          ? { status: "succeeded" as const, failureReason: null }
          : classifyRunOutcome(exit, active.isStopRequested, active.reportedResult);
    if (!limitResetAt && outcome.status === "failed" && active.isResumed && !active.hasSessionStarted && (await this.replaceFailedResume(runId, describeFailedResume(exit)))) return;
    if (limitResetAt) this.updateRun(runId, { usageLimitResetAt: limitResetAt.toISOString() });
    this.updateRun(runId, { ...outcome, ...this.settleGoal(runId, active, outcome.status), lastActivity: describeRunEnd(outcome.status), finishedAt: this.deps.now().toISOString() });
    await this.persist();
    this.startQueuedRuns();
    this.continueGathering(runId);
  }

  private async replaceFailedResume(runId: string, reason: string): Promise<boolean> {
    const resumedAt = (this.requireRun(runId).resumedAt ?? []).slice(0, -1);
    this.updateRun(runId, { status: "interrupted", resumedAt, finishedAt: this.deps.now().toISOString() });
    if (!this.taskCoordinator.replaceFailedResume(runId, `the session did not come back (${reason})`)) return false;
    await this.persist();
    this.startQueuedRuns();
    return true;
  }

  private queueReplacement(runId: string, reason: string, lastSnapshot: string | null): Run {
    const old = this.requireRun(runId);
    const isWorktreePresent = existsSync(join(this.worktreePathOf(old), ".git"));
    const replacement = createRunRecord(replacementOf(old, { id: this.deps.createId(), createdAt: this.deps.now().toISOString(), isWorktreePresent, lastSnapshot }));
    this.updateRun(runId, {
      status: "interrupted",
      failureReason: `Could not resume: ${reason}. The step started again in run ${shortId(replacement.id)}.`,
      worktreePath: null,
    });
    this.runs.set(replacement.id, replacement);
    this.deps.notify({ notification: "run-updated", run: replacement });
    return replacement;
  }

  private settleGoal(runId: string, active: ActiveRun, status: Run["status"]): Partial<Run> {
    const run = this.requireRun(runId);
    if (run.goalRounds === null || run.goalOutcome !== null || status !== "succeeded") return {};
    if (!active.isGoalArmed) return { goalOutcome: "not-met", goalFeedback: GOAL_NOT_ARMED_FEEDBACK };
    if (!active.goalVerdict) return { goalOutcome: "not-met", goalFeedback: GOAL_NO_VERDICT_FEEDBACK };
    if (!active.goalVerdict.isMet) return { goalOutcome: "not-met", goalFeedback: active.goalVerdict.reason };
    return { goalOutcome: "met" };
  }

  private continueGathering(runId: string): void {
    const run = this.requireRun(runId);
    void this.background.track(this.followUpRun(run), run.taskId);
  }

  private async followUpRun(run: Run): Promise<void> {
    if (run.role === "pr-review") {
      await this.pullRequestReviewer?.onRunFinished(run).catch((error: unknown) => this.deps.reportError(`Finishing pull request review run ${run.id} failed`, error));
      return;
    }
    if (run.taskId) {
      await this.taskCoordinator
        .onRunFinished(run)
        .catch((error: unknown) => this.deps.reportError(`Task step after run ${run.id} failed`, error))
        .finally(() => this.pumpTasks());
      return;
    }
    if (run.resolvesRunId) {
      await this.completeResolutionRun(run.id).catch((error: unknown) => this.reportGatherFailure(run.resolvesRunId ?? run.id, error));
      return;
    }
    const isReadyToGather = run.status === "succeeded" && run.worktreePath !== null && this.deps.autoGather;
    if (!isReadyToGather) return;
    await this.gatherRun(run.id).catch((error: unknown) => this.reportGatherFailure(run.id, error));
  }

  private reportGatherFailure(runId: string, error: unknown): void {
    this.deps.reportError(`Gathering run ${runId} failed`, error);
    this.markNeedsYou(runId, `Could not be gathered: ${error instanceof Error ? error.message : String(error)}`);
  }

  private failRunAfterError(runId: string, error: unknown): void {
    this.deps.reportError(`Run ${runId} failed unexpectedly`, error);
    this.activeRuns.delete(runId);
    if (this.isShuttingDown) return;
    const message = error instanceof Error ? error.message : String(error);
    this.updateRun(runId, { status: "failed", failureReason: message, finishedAt: this.deps.now().toISOString() });
    const recording = this.deps.runLog
      .close(runId)
      .then(() => this.persist())
      .catch((closeError: unknown) => this.deps.reportError(`Failed to record failure of run ${runId}`, closeError))
      .finally(() => {
        this.startQueuedRuns();
        this.continueGathering(runId);
      });
    void this.background.track(recording, this.requireRun(runId).taskId);
  }

  private updateRun(runId: string, patch: Partial<Run>): Run {
    const next: Run = { ...this.requireRun(runId), ...patch };
    this.runs.set(runId, next);
    this.deps.notify({ notification: "run-updated", run: next });
    return next;
  }

  private persist(): Promise<void> {
    return this.deps.store.save({
      workspaces: this.listWorkspaces(),
      projects: [...this.projects],
      runs: this.listRuns(),
      tasks: this.taskCoordinator.listTasks(),
      agents: this.team.listAgents(),
      workflows: this.team.listWorkflows(),
      issueSources: this.issuePoller.list(),
      teamFile: this.teamFile.path,
      repositorySettings: [...this.repositorySettings.values()],
      maxConcurrentRuns: this.maxConcurrentRunsOverride,
      pausedUntil: this.pausedUntil?.toISOString() ?? null,
      workerSettings: [...this.workerSettings.values()],
      setupConfirmations: [...this.setupConfirmations],
    });
  }

  private requireWorkspace(workspaceId: string): Workspace {
    const workspace = this.workspaces.find((candidate) => candidate.id === workspaceId);
    if (!workspace) throw new OrchestratorError(`Workspace ${workspaceId} does not exist`);
    return workspace;
  }

  private requireRun(runId: string): Run {
    const run = this.runs.get(runId);
    if (!run) throw new OrchestratorError(`Run ${runId} does not exist`);
    return run;
  }

  private requireProject(projectId: string): Project {
    const project = this.projects.find((candidate) => candidate.id === projectId);
    if (!project) throw new OrchestratorError(`Project ${projectId} does not exist`);
    return project;
  }

  private requireActiveRun(runId: string): ActiveRun {
    const active = this.activeRuns.get(runId);
    if (!active) throw new OrchestratorError(`Run ${runId} is not active`);
    return active;
  }
}
