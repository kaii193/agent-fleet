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
  | "rejected"
  | "not-needed";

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

export type TaskClosureReference = { kind: "commit"; commit: string } | { kind: "pull-request"; url: string };

export interface TaskClosure {
  kind: "pull-request-merged" | "pull-request-closed" | "done-elsewhere" | "replaced";
  closedBy: "agent-fleet" | "app-user" | "mcp-user";
  reference: TaskClosureReference;
  at: string;
}

export interface TaskStack {
  taskId: string;
  prUrl: string;
  branch: string;
  head: string | null;
  closedAt: string | null;
}

export interface TaskDependencyWait {
  finish: string[];
  merge: string[];
  reason: string | null;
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
  waitForMerge: boolean;
  stack: TaskStack | null;
  dependencyWait: TaskDependencyWait | null;
  parentId: string | null;
  integrationBranch: string | null;
  diagnosisCount: number;
  diagnosisNote: string | null;
  failureSummary: string | null;
  descriptionSummary: string | null;
  reviewSummary: string | null;
  passedSteps: string[];
  archivedAt: string | null;
  fixesPullRequest?: { url: string; branch: string; mergeBase?: string | null; previousHead?: string | null } | null;
  // The pull request whose deferred review findings this task fixes after it is merged.
  followsPullRequest?: string | null | undefined;
  closure?: TaskClosure | null;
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
  handoverGaps?: HandoverGap[] | undefined;
  criteria: string[];
  personTodos: string[];
  proofChecks?: ProofCheck[] | undefined;
  // Changes a person must look at before merging: existing tests, CI or fixtures changed, or a
  // mock or fake service added. Set, they keep the task from merging on its own.
  suspectChanges?: string[] | undefined;
  reopenedAt?: string | null | undefined;
  // At intake, how each criterion will be proven: the command planned for it and what it did on the
  // target branch, before any change (it should fail there).
  proofPlan?: PlannedProof[] | undefined;
  // Settled in the chat where the task was written (check_task); intake then skips the supervisor.
  preChecked?: { commitTitle: string | null; proofs: (string | null)[]; checkedAt: string } | null | undefined;
  // Criteria QC did not test again this round, because Agent Fleet reran their last proof and it
  // still passed; a last full QC pass runs before the task is done.
  qcCarried?: string[] | undefined;
  qcFinalPass?: boolean | undefined;
  // The code review that runs once QC passed, before the pull request.
  codeReviewRunId?: string | null | undefined;
  codeReviewed?: boolean | undefined;
  codeReviewBlocks?: number | undefined;
  reviewReturns?: ReviewReturns | null | undefined;
  // How often the code review or QC ended without writing its report, and whether the code review
  // never came through at all (a person must read the code).
  missingReports?: { codeReview: number; qc: number } | undefined;
  isCodeUnreviewed?: boolean | undefined;
  // A problem with the task itself found only after it was handed over: intake should have caught it.
  specEscape?: { at: string; reason: string } | null | undefined;
  rescueAttempts?: TaskRescueAttempt[] | undefined;
  rescueFailures?: number | undefined;
  rescueGaveUp?: TaskRescueGiveUp | null | undefined;
  cardSummary?: TaskCardSummary | null | undefined;
  isChecking?: boolean;
  interruption?: TaskInterruption | null | undefined;
  isStoppedByPerson: boolean;
  decisions: TaskDecision[];
  acceptance: string[];
  verification: TaskVerification | null;
  failureReason: string | null;
  isRetryable: boolean;
  retryCount: number;
  isChecked: boolean;
  isHeld: boolean;
  spent: TaskSpent;
  budget: TaskBudget | null;
  ledger: LedgerRound[];
  diagnosesUsed: number;
  ladderStep: number;
  // When a task waiting to be tried again on its own is tried; the guard checks it every minute.
  nextAttemptAt?: string | null | undefined;
  stopKind: StopKind | null;
  questions: TaskQuestion[];
  claims: string[];
  roundNote: string | null;
  todayCheck: string | null;
  pendingSnapshots: Record<string, string>;
  installedWorktrees: string[];
  createdAt: string;
  updatedAt: string;
}

export interface TaskInterruption {
  at: string;
  runIds: string[];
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
  antiStuck?: AntiStuckSettings | undefined;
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
  fingerprints?: string[] | undefined;
  passing?: string[] | undefined;
}

// Phase 3: a task finishes, or stops early with a report (docs/design/phase-3-finish-or-stop.md).
export type StopKind = "budget" | "stalled" | "oscillating" | "blocked" | "environment" | "permission" | "question" | "probe" | "not-ready";

export type HandoverGapCode = "no-proof" | "no-criteria" | "spec" | "uncovered" | "lands-locally" | "rescuer-off" | "no-developer" | "refused-command" | "proof-plan";

export interface HandoverGap {
  code: HandoverGapCode;
  count: number;
  detail: string;
  reason: string;
  todo: string;
  items: string[];
}

export interface TaskSpent {
  rounds: number;
  runs: number;
  costUsd: number;
  activeMs: number;
  granted: number;
}

export interface TaskBudget {
  rounds: number;
  hours: number;
  costUsd: number | null;
}

// One pass of developing and checking, as Agent Fleet saw it from outside.
export interface LedgerRound {
  round: number;
  at: string;
  diffHash: Record<string, string>;
  files: Record<string, string[]>;
  failures: string[];
  passing: string[];
  met: string[];
  notMet: string[];
  verdict: ReviewVerdict | null;
  snapshots: Record<string, string>;
  hasHandoff: boolean;
  judgement: string;
  // What the watchdog ended in this round's developer runs, if anything.
  stuckRun?: string | null | undefined;
  // What the developers tried that did not work, read from their runs' events.
  tried?: string[] | undefined;
}

// How often reviews in a row sent the work back for the same problem, where it was, and the
// commands that show it; isRerun once Agent Fleet has run those on the developer's fix.
export interface ReviewReturns {
  count: number;
  places: string[];
  commands: string[];
  isRerun: boolean;
  // Who sent the work back last: only a clear review of the same kind ends the count.
  by: "qc" | "code";
  // A diagnosis looked for the root cause of this problem, not of an earlier one.
  isDiagnosed?: boolean | undefined;
}

export interface TaskQuestion {
  id: string;
  question: string;
  assumed: string;
  impact: "low" | "high" | "owner";
  status: "assumed" | "open" | "answered";
  answer: string | null;
  round: number;
}

export interface ReadyCheck {
  command: string;
  start: string | null;
  waitSeconds: number;
}

export interface AntiStuckSettings {
  policy: "enforce" | "shadow";
  budget: TaskBudget;
  readyChecks: ReadyCheck[];
  escalationModel: string | null;
  exclusivePaths: string[];
  installCommand: string | null;
  resumeSessions: boolean;
  // Run the acceptance commands on the target branch at intake. Off for repositories whose
  // acceptance commands are slow or costly (real model evals).
  probeAcceptance: boolean;
  // Ends a developer run that is stuck while it is still running; the task goes on with a new
  // session in its next round.
  watchdog: WatchdogSettings;
  // Checks at intake that the task can run to its pull request with no person: it has criteria,
  // the repository lands by pull request, the Task Rescue Worker acts, and the developer may run the
  // acceptance commands. A task that fails one waits at intake. Off only for repositories that
  // accept a task waiting for a person after the handover.
  handoverGate: boolean;
  // Each criterion QC passes must name a file of its own output (a response, a screenshot, a
  // script's output) in the task's qc folder, or it counts as not met.
  requireProofFiles: boolean;
  // Files a developer may not change to make a check pass (globs, such as "scripts/accept/**"):
  // Agent Fleet puts them back before it runs the checks. Name only measuring scripts, never product
  // code or tests a task may have to extend. A changed file an acceptance command names, but not
  // listed here, is a box on the pull request instead.
  protectedPaths: string[];
  // Once QC passed every criterion, one code review of the diff before the pull request, on
  // codeReviewModel when set (a model other than the developer's).
  codeReview: boolean;
  codeReviewModel: string | null;
  // Agent Fleet runs the task's acceptance commands itself after each round, as it does the gates,
  // instead of trusting the verifier's report of them. Off for acceptance commands too slow or
  // costly to run twice (a long eval).
  rerunAcceptance: boolean;
}

export interface WatchdogSettings {
  // The same call failing the same way this many times, with no progress in between.
  repeatLimit: number;
  // Minutes of work, not counting waits for background commands, with no change in the worktree.
  noProgressMinutes: number;
  // Minutes of changes, once a check has failed, with no check getting better (a failing command
  // passing, fewer tests failing, a build error becoming a test failure). 0 turns it off.
  noResultMinutes: number;
  // Minutes of work one run may use, not counting waits for background commands.
  activeMinutes: number;
  // Agent turns one run may take; null for no limit.
  maxTurns: number | null;
}

export type RunWatchdogKind = "repeating" | "no-progress" | "no-result" | "oscillating" | "run-cap" | "task-hours" | "silent";

export const DEFAULT_WATCHDOG: WatchdogSettings = { repeatLimit: 5, noProgressMinutes: 30, noResultMinutes: 45, activeMinutes: 90, maxTurns: null };

export const DEFAULT_EXCLUSIVE_PATHS: readonly string[] = ["**/openapi.yaml", "**/openapi.yml", "**/ERD.md", "**/migrations/**", "**/prisma/schema.prisma", "**/alembic/versions/**"];

export const DEFAULT_ANTI_STUCK: AntiStuckSettings = {
  policy: "enforce",
  budget: { rounds: 8, hours: 6, costUsd: null },
  readyChecks: [],
  escalationModel: null,
  exclusivePaths: [...DEFAULT_EXCLUSIVE_PATHS],
  installCommand: null,
  resumeSessions: false,
  probeAcceptance: true,
  watchdog: { ...DEFAULT_WATCHDOG },
  handoverGate: true,
  rerunAcceptance: true,
  requireProofFiles: true,
  protectedPaths: [],
  codeReview: true,
  codeReviewModel: null,
};

export type RescueGiveUpCode = "out-of-rescues" | "left" | "worker-error";

export interface TaskRescueAttempt {
  at: string;
  verdict: "rewrite-proof" | "fix-command" | "decide" | "retry" | "person-part";
  stoppedBecause: string;
  reason: string;
}

export interface TaskRescueGiveUp {
  code: RescueGiveUpCode;
  rootCause: string;
  why: string;
  needed: string;
  rescues: number;
  at: string;
}

export type TaskCardKind = "setup" | "pull-request" | "stopped" | "needs-input" | "rescue";

export interface TaskCardNote {
  kind: TaskCardKind;
  items: string[];
}

export interface TaskCardSummary {
  note: TaskCardNote;
  what: string;
  todo: string;
  groups: number[][];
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
  // The last commit Agent Fleet pushed, and, once merged, whether a person added commits first.
  agentHead?: string | null | undefined;
  changedByPerson?: boolean | null | undefined;
  pullRequest?: LandingPullRequest | null | undefined;
}

export interface LandingPullRequest {
  setupTodos: string[];
  isDraft: boolean;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  checks: PullRequestChecks;
  failingChecks: string[];
  checkedAt: string;
}

export interface SetupConfirmation {
  url: string;
  projectId: string;
  items: string[];
  confirmedBy: string;
  confirmedAt: string;
}

// How Agent Fleet checked one criterion the verifier passed: it ran the verifier's command again
// and it passed ("rerun"); there was no command it could run again ("weak": a person checks it); or
// it ran it and it failed ("failed": the criterion is not met).
export interface PlannedProof {
  criterion: string;
  command: string | null;
  // fails: fails on the target branch, as it should before the change; passes: already passes, so it
  // proves nothing; cannot-run: it cannot run here; none: no command; manual: the person accepted
  // checking it by hand ("(kiểm tay)" on the criterion); unwritten: it runs a test or script the
  // developer will write; broken: the command itself is wrong; gate: one of the repository's
  // gates proves it, which Agent Fleet runs and judges itself in the review step.
  status: "fails" | "passes" | "cannot-run" | "none" | "manual" | "unwritten" | "broken" | "gate";
  detail: string;
}

export interface ProofCheck {
  criterion: string;
  strength: "rerun" | "weak" | "failed";
  command: string | null;
  detail: string;
  // QC's own output files for this criterion, relative to the task's folder.
  files?: string[] | undefined;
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

export interface ManualCheckNote {
  check: string;
  note: string;
}

// A commit an agent review blocked; the number of them says which review round a pull request is in.
export interface BlockedReview {
  sha: string;
  reportPath: string | null;
  summary: string | null;
  at: string;
}

// An Important finding of a late review round that does not hold the merge: a follow-up task fixes it.
export interface FollowUpFinding {
  title: string;
  locations: string[];
  detail: string;
}

// What the PR Reviewer Worker does next about a fix task that ended without fixing the pull request:
// write a refused one again, or bring in the base branch that holds a fix made elsewhere.
export type PendingFix = "rewrite" | "update-base";

// One try per fix task closed as fixed elsewhere. "not-on-base" and "failed" are tried again at
// every check; the others are final.
export interface PullRequestBaseUpdate {
  fixTaskId: string;
  outcome: "pushed" | "already-in" | "conflict" | "not-on-base" | "failed";
  detail: string | null;
  previousHead: string;
  head: string;
  hadChecks: boolean;
  at: string;
}

export interface FixRewrites {
  sha: string;
  count: number;
}

// What can make the checks of a pull request pass without its product working, read from the change
// it holds at one commit: also what a fix task or a person pushed after the task that opened it.
export interface PullRequestHeadChanges {
  sha: string;
  baseRef: string;
  lines: string[];
}

export type PullRequestProblem = "conflict" | "failing-ci" | "review-findings";

// An older open pull request that changes the same files.
export interface EarlierPullRequest {
  number: number;
  files: string[];
}

// Why the PR Reviewer Worker makes no fix task any more: a person has to clear something, one of its
// two limits is reached, or it could not get a usable fix task.
export type UnfixableCode = "blocker" | "tried-enough" | "cost-limit" | "fix-not-created";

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
  manualCheckNotes?: ManualCheckNote[] | undefined;
  afterMergeTodos?: string[];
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
  // What each task of fixTaskIds was made for; shorter than that list for tasks made before this was kept.
  fixProblems?: PullRequestProblem[];
  // What the agent reviews of this pull request cost, in US dollars.
  reviewCostUsd?: number;
  // How often the review of this commit was started again because its run broke off.
  reviewRetries?: { sha: string; count: number } | null;
  worksAfter?: EarlierPullRequest | null;
  fixRequestedSha?: string | null;
  unfixableReason?: string | null;
  unfixableCode?: UnfixableCode | null;
  // The fix task that fixTaskStop, isFixTaskRunning and isFixPushed describe: the last of fixTaskIds,
  // or the newest one on the pull request once that was replaced.
  reportedFixTaskId?: string | null;
  fixTaskStop?: string | null;
  isFixTaskRunning?: boolean;
  isFixPushed?: boolean;
  fixError?: string | null;
  pendingFix?: PendingFix | null | undefined;
  baseUpdate?: PullRequestBaseUpdate | null | undefined;
  fixRewrites?: FixRewrites | null | undefined;
  headChanges?: PullRequestHeadChanges | null | undefined;
  // Whether the review of this commit was told what loosening a conftest.py means.
  knowsConftestRules?: boolean;
  statusComment?: string | null;
  blockedReviews?: BlockedReview[];
  followUps?: FollowUpFinding[];
  followUpTaskId?: string | null;
  followUpError?: string | null;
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
  reason?: string;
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
  // Whether finished tasks really did what was asked, over the last days: merged as Agent Fleet
  // left them, or a person added commits first, or reopened.
  outcomes?: TaskOutcomes | undefined;
}

export interface TaskOutcomes {
  days: number;
  merged: number;
  mergedAsIs: number;
  changedByPerson: number;
  reopened: number;
  // Tasks whose own problem was found only after they were handed over.
  specEscapes: { title: string; reason: string }[];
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
  model?: string | null | undefined;
  resumeSessionId?: string | null | undefined;
  // Set when the watchdog ended the run because it was stuck while running.
  watchdog?: { kind: RunWatchdogKind; detail: string } | null | undefined;
  // The model the session really ran on, and time the machine slept during the run.
  modelUsed?: string | null | undefined;
  sleptMs?: number | undefined;
  // The agent's process, so a restarted daemon can end one the old daemon left running.
  pid?: number | null | undefined;
  spawnedAt?: string | null | undefined;
  resumedAt?: string[] | undefined;
  isResumePending?: boolean | undefined;
  lastSeenAt?: string | null | undefined;
  stopRequestedAt?: string | null | undefined;
  replacesRunId?: string | null | undefined;
  restoreCommit?: string | null | undefined;
}
