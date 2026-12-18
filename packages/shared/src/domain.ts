export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "stopped" | "interrupted";

export type RunMergeState = "waiting" | "resolving" | "merged" | "needs-you";

export type RunRole = "adhoc" | "plan" | "dev" | "review" | "resolve" | "supervise" | "diagnose" | "pr-review";

export type TaskStage =
  | "on-hold"
  | "backlog"
  | "checking"
  | "needs-input"
  | "planning"
  | "awaiting-approval"
  | "developing"
  | "reviewing"
  | "landing"
  | "done"
  | "failed"
  | "rejected";

export type TaskPriority = "P0" | "P1" | "P2" | "P3";

export type TaskRisk = "low" | "medium" | "high";

export type TaskMode = { kind: "auto" } | { kind: "workflow"; workflowId: string } | { kind: "goal-only"; review: boolean };

export type AgentRole = "plan" | "dev" | "review" | "supervise";

export type StepRole = Exclude<AgentRole, "supervise">;

export interface AgentProfile {
  id: string;
  name: string;
  role: AgentRole;
  model: string | null;
  skills: string[];
  instructions: string;
  projectIds: string[];
  commandAllowlist: string[];
}

export interface WorkflowStep {
  role: StepRole;
  agentId: string;
  waitForApproval: boolean;
}

export interface Workflow {
  id: string;
  name: string;
  steps: WorkflowStep[];
}

export type ReviewVerdict = "blocking" | "clear";

export interface TaskGoal {
  condition: string;
  rounds: number;
}

export type GoalOutcome = "met" | "not-met";

export interface TaskSource {
  kind: "github-issue";
  number: number;
  url: string;
}

export interface IssueSource {
  projectId: string;
  label: string;
  workflowId: string;
  isEnabled: boolean;
  lastPolledAt: string | null;
  lastError: string | null;
  importedCount: number;
}

export interface Task {
  id: string;
  homeProjectId: string;
  title: string;
  description: string;
  stage: TaskStage;
  workflowName: string;
  steps: WorkflowStep[];
  stepIndex: number;
  reviewVerdict: ReviewVerdict | null;
  goal: TaskGoal | null;
  source: TaskSource | null;
  priority: TaskPriority;
  risk: TaskRisk | null;
  dependsOn: string[];
  parentId: string | null;
  integrationBranch: string | null;
  diagnosisCount: number;
  diagnosisNote: string | null;
  failureSummary: string | null;
  reviewSummary: string | null;
  passedSteps: string[];
  archivedAt: string | null;
  fixesPullRequest?: { url: string; branch: string; mergeBase?: string | null } | null;
  isUnclear: boolean;
  failureKind: FailureKind | null;
  recovery: TaskRecovery | null;
  mode: TaskMode;
  checkRunId: string | null;
  readinessNote: string | null;
  reviewRound: number;
  fixRunIds: string[];
  commitTitle: string | null;
  landings: TaskLanding[];
  targetBranch: string | null;
  planRunIds: string[];
  planPath: string | null;
  repoOrder: string[][];
  devRunIds: string[];
  reviewRunId: string | null;
  reviewPath: string | null;
  devStepIndex: number;
  revisionNote: string | null;
  reopenNote: string | null;
  needsPerson: string | null;
  criteria: string[];
  personTodos: string[];
  isChecking?: boolean;
  isStoppedByPerson: boolean;
  decisions: TaskDecision[];
  acceptance: string[];
  verification: TaskVerification | null;
  failureReason: string | null;
  isRetryable: boolean;
  retryCount: number;
  isChecked: boolean;
  isHeld: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Project {
  id: string;
  name: string;
  repoPath: string;
}

export interface WorkspaceRepo {
  projectId: string;
  role: string;
  hint: string;
}

export interface Workspace {
  id: string;
  name: string;
  rootPath: string;
  repos: WorkspaceRepo[];
  sharedSkills: string[];
  contextPath: string | null;
  claudeMdExcludes: string[];
}

export type LandingMode = "local" | "pr" | "pr-auto-merge";

export type MergeMethod = "squash" | "merge" | "rebase";

export interface TestAccount {
  who: string;
  loginEnv: string;
  passwordEnv: string;
}

export interface PullRequestRules {
  titlePattern: string | null;
  branchPattern: string | null;
  bodyPattern: string | null;
  protectedPaths: string[];
  changeRequestFile: string | null;
}

export interface RepositorySettings {
  projectId: string;
  linkPaths: string[];
  setupCommands: string[];
  gates: string[];
  reviewRounds: number;
  landing: LandingMode;
  targetBranch: string | null;
  allowedTargetBranches: string[];
  mergeMethod: MergeMethod;
  testAccounts?: TestAccount[];
  pullRequestRules?: PullRequestRules | undefined;
}

export type FailureKind = "code" | "conflict" | "environment" | "permission" | "spec";

export interface TaskRecovery {
  kind: "goal" | "review" | "landing";
  reason: string;
  runId: string | null;
}

export interface TaskVerification {
  passed: boolean;
  path: string;
  at: string;
  failures: string[];
  repeats: number;
}

export interface TaskDecision {
  by: "person" | "rescue-worker" | "evaluator" | "planner";
  note: string;
  reason: string | null;
  at: string;
}

export interface TaskLanding {
  projectId: string;
  branch: string;
  prUrl: string | null;
  autoMerge: boolean;
  state: "local" | "open" | "merged" | "closed";
  note: string | null;
  openedAt?: string | null;
  settledAt?: string | null;
}

export interface StorageUsage {
  dataDir: string;
  runLogBytes: number;
  taskFileBytes: number;
  sweepReportBytes: number;
  sweepReportCount: number;
  daemonLogBytes: number;
  finishedTaskCount: number;
  leftoverWorktreeCount: number;
}

export type StorageTarget = "finished-tasks" | "leftover-worktrees" | "sweep-reports" | "daemon-log";

export interface StorageClearResult {
  removed: number;
  skipped: string[];
}

export type PullRequestChecks = "passing" | "failing" | "pending" | "none";

export type PullRequestDecision = "waiting" | "reviewing" | "blocked" | "needs-human" | "would-merge" | "merged" | "skipped";

export interface PullRequestReview {
  id: string;
  projectId: string;
  repository: string;
  number: number;
  title: string;
  url: string;
  baseRef: string;
  headRef: string;
  headSha: string;
  isDraft: boolean;
  labels: string[];
  checks: PullRequestChecks;
  failingChecks: string[];
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  protectedPaths: string[];
  manualChecks: string[];
  manualChecksDone: string[];
  reviewedSha: string | null;
  reviewRunId: string | null;
  reviewVerdict: ReviewVerdict | null;
  reviewSummary: string | null;
  reviewPath: string | null;
  reviewError: string | null;
  decision: PullRequestDecision;
  reasons: string[];
  checkedAt: string;
  mergedAt?: string | null;
  fixTaskIds?: string[];
  fixRequestedSha?: string | null;
  unfixableReason?: string | null;
  statusComment?: string | null;
}

export interface SweepTaskNote {
  taskId: string;
  title: string;
  note: string;
}

export interface SweepStoppedRun {
  runId: string;
  taskId: string | null;
  title: string;
  idleMinutes: number;
}

export interface SweepPullRequest {
  taskId: string;
  title: string;
  prUrl: string;
  ageHours: number;
  checks: PullRequestChecks;
}

export interface SweepReport {
  finishedAt: string;
  reportPath: string | null;
  stoppedRuns: SweepStoppedRun[];
  retriedTasks: SweepTaskNote[];
  blockedTasks: SweepTaskNote[];
  waitingTasks: SweepTaskNote[];
  stalePullRequests: SweepPullRequest[];
  errors: string[];
}

export interface TeamFileStatus {
  path: string | null;
  loadedAt: string | null;
  error: string | null;
}

export interface Run {
  id: string;
  usageLimitResetAt?: string | null | undefined;
  projectId: string;
  prompt: string;
  worktreeName: string;
  status: RunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  sessionId: string | null;
  worktreePath: string | null;
  baseCommit: string | null;
  totalCostUsd: number | null;
  permissionDenialCount: number;
  failureReason: string | null;
  lastActivity: string | null;
  mergedInto: string | null;
  mergeState: RunMergeState | null;
  mergeNote: string | null;
  resolvesRunId: string | null;
  taskId: string | null;
  role: RunRole;
  agentId: string | null;
  extraDirs: string[];
  instructions: string | null;
  goalRounds: number | null;
  goalOutcome: GoalOutcome | null;
  goalFeedbackCount: number;
  goalFeedback: string | null;
}
