import type { PlannedProof, AgentProfile, IssueSource, Project, PullRequestReview, Run, StorageClearResult, StorageTarget, StorageUsage, SweepReport, Task, TaskCardNote, TaskGoal, TaskMode, TaskPriority, TaskRisk, TeamFileStatus, Workflow, Workspace } from "./domain.ts";
import type { RunEvent } from "./run-event.ts";

export interface WorkspaceContext {
  path: string;
  content: string | null;
}

export interface TaskDocument {
  path: string;
  content: string;
}

export interface TaskDocuments {
  // One page with where the task stands, written by Agent Fleet from its state.
  summary?: TaskDocument | null;
  plan: TaskDocument | null;
  review: TaskDocument | null;
  diagnosis: TaskDocument | null;
  checks: TaskDocument | null;
  pullRequest: TaskDocument | null;
  proof: TaskDocument | null;
  verification: TaskDocument | null;
  images: Record<string, string>;
}

export interface TaskDraftParams {
  homeProjectId: string;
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

// What a task's author and Claude settled at intake, in the chat where the task was written, with
// check_task: the task then skips the supervisor's own check when it is created.
export interface TaskIntakeCheck {
  commitTitle: string | null;
  // The command planned to prove criterion n (index n - 1), or null for none.
  proofs: (string | null)[];
  checkedAt: string;
}

export interface CreateTaskParams extends TaskDraftParams {
  hold?: boolean;
  checked?: TaskIntakeCheck | null;
}

export interface CheckTaskParams extends TaskDraftParams {
  proofs: (string | null)[];
}

export interface TaskCheckResult {
  // True when the task can be handed over: nothing below stops it at intake.
  ready: boolean;
  gaps: string[];
  proofPlan: PlannedProof[];
  needsIssue: boolean;
  checkedAt: string;
}

export interface SkillSummary {
  name: string;
  description: string;
}

export interface DaemonMethods {
  listSkills: { params: Record<string, never>; result: SkillSummary[] };
  listAgents: { params: Record<string, never>; result: AgentProfile[] };
  saveAgent: { params: { agent: Omit<AgentProfile, "id"> & { id: string | null } }; result: AgentProfile };
  deleteAgent: { params: { agentId: string }; result: { deleted: true } };
  listWorkflows: { params: Record<string, never>; result: Workflow[] };
  saveWorkflow: { params: { workflow: Omit<Workflow, "id"> & { id: string | null } }; result: Workflow };
  deleteWorkflow: { params: { workflowId: string }; result: { deleted: true } };
  getTeamFile: { params: Record<string, never>; result: TeamFileStatus };
  setTeamFile: { params: { path: string | null }; result: TeamFileStatus };
  listIssueSources: { params: Record<string, never>; result: IssueSource[] };
  saveIssueSource: { params: { source: Pick<IssueSource, "projectId" | "label" | "workflowId" | "isEnabled"> }; result: IssueSource };
  deleteIssueSource: { params: { projectId: string }; result: { deleted: true } };
  pollIssueSource: { params: { projectId: string }; result: IssueSource };
  listTasks: { params: Record<string, never>; result: Task[] };
  createTask: { params: CreateTaskParams; result: Task };
  checkTask: { params: CheckTaskParams; result: TaskCheckResult };
  updateTask: { params: { taskId: string; draft: Omit<TaskDraftParams, "homeProjectId"> }; result: Task };
  resubmitTask: { params: { taskId: string }; result: Task };
  startTasks: { params: { taskIds: string[] }; result: Task[] };
  stopTasks: { params: { taskIds: string[] }; result: Task[] };
  holdTasks: { params: { taskIds: string[] }; result: Task[] };
  approveTask: { params: { taskId: string }; result: Task };
  passTask: { params: { taskId: string }; result: Task };
  reopenTask: { params: { taskId: string; note: string }; result: Task };
  answerTask: { params: { taskId: string; note: string }; result: Task };
  archiveTasks: { params: { taskIds: string[] }; result: Task[] };
  listPullRequestReviews: { params: Record<string, never>; result: PullRequestReview[] };
  saveWorkerSettings: { params: WorkerSettings; result: WorkerInfo };
  listWorkerActivity: { params: { id: string }; result: WorkerActivity[] };
  confirmPullRequestSetup: { params: { url: string; items: string[] }; result: PullRequestReview[] };
  reviewPullRequestsNow: { params: { id?: string }; result: PullRequestReview[] };
  runWorkerNow: { params: { id: string }; result: WorkerInfo[] };
  unarchiveTasks: { params: { taskIds: string[] }; result: Task[] };
  rejectTask: { params: { taskId: string }; result: Task };
  closeTaskDoneElsewhere: { params: { taskId: string; commit?: string | null; pullRequest?: string | null; closedBy: "app-user" | "mcp-user" }; result: Task };
  requestTaskChanges: { params: { taskId: string; note: string }; result: Task };
  getTaskDocuments: { params: { taskId: string }; result: TaskDocuments };
  summarizeTaskOnOpen: { params: { taskId: string }; result: { accepted: true } };
  summarizeTaskCard: { params: { taskId: string; note: TaskCardNote }; result: { accepted: true } };
  listWorkspaces: { params: Record<string, never>; result: Workspace[] };
  createWorkspace: { params: { name: string; rootPath: string }; result: Workspace };
  addWorkspaceRepo: { params: { workspaceId: string; projectId: string; role: string; hint: string }; result: Workspace };
  getWorkspaceContext: { params: { workspaceId: string }; result: WorkspaceContext };
  saveWorkspaceContext: { params: { workspaceId: string; content: string }; result: WorkspaceContext };
  saveWorkspaceSkills: { params: { workspaceId: string; skills: string[] }; result: Workspace };
  listProjects: { params: Record<string, never>; result: Project[] };
  addProject: { params: { repoPath: string }; result: Project };
  listRuns: { params: Record<string, never>; result: Run[] };
  createRun: { params: { projectId: string; prompt: string }; result: Run };
  stopRun: { params: { runId: string }; result: Run };
  getRunEvents: { params: { runId: string }; result: RunEvent[] };
  getRunDiff: { params: { runId: string }; result: { diff: string } };
  deleteRunWorktree: { params: { runId: string; isUnmergedBranchConfirmed: boolean }; result: WorktreeDeletionResult };
  shutdown: { params: Record<string, never>; result: { acknowledged: true } };
  getDaemonInfo: { params: Record<string, never>; result: DaemonInfo };
  getUpdateReadiness: { params: Record<string, never>; result: UpdateReadiness };
  holdNewWork: { params: { isHeld: boolean }; result: UpdateReadiness };
  resumeAfterUsageLimit: { params: Record<string, never>; result: DaemonInfo };
  mergeRun: { params: { runId: string }; result: Run };
  getSweepReport: { params: Record<string, never>; result: SweepReport | null };
  runSweep: { params: Record<string, never>; result: SweepReport };
  getStorageUsage: { params: Record<string, never>; result: StorageUsage };
  setMaxConcurrentRuns: { params: { count: number }; result: DaemonInfo };
  deleteTask: { params: { taskId: string }; result: { deleted: true } };
  clearStorage: { params: { target: StorageTarget }; result: StorageClearResult };
}

export type RunMergeResult =
  | { outcome: "merged"; integrationBranch: string; commit: string }
  | { outcome: "nothing-to-merge"; integrationBranch: string }
  | { outcome: "conflict"; integrationBranch: string; conflictedFiles: string[] };

export interface AgentSetup {
  model: string | null;
  allowedTools: string[];
  maxTurns: number | null;
  maxBudgetUsd: number | null;
}

export type SkillState = "current" | "installed" | "updated" | "edited" | "failed";

export interface SkillStatus {
  name: string;
  state: SkillState;
  hasNewVersion: boolean;
  detail: string | null;
  // Only on a kept ("edited") copy that no marker proves its owner changed.
  isOriginUnknown?: boolean;
}

export interface SkillsReport {
  directory: string;
  skills: SkillStatus[];
  error: string | null;
  installsWhenMissing?: readonly string[];
}

export interface DaemonInfo {
  maxConcurrentRuns: number;
  autoGather: boolean;
  issuePollMinutes: number;
  sweepMinutes: number;
  pausedUntil: string | null;
  stuckMinutes: number;
  agent: AgentSetup;
  workers: WorkerInfo[];
  // Left out by a daemon that does not install skills, and by one older than this field.
  skills?: SkillsReport;
}

export interface UpdateReadiness {
  daemonPid: number;
  isHoldingNewWork: boolean;
  runningTasks: number;
  otherRuns: number;
  isIdle: boolean;
}

export type WorkerMode = "shadow" | "merge";

export interface WorkerSettings {
  id: string;
  isEnabled: boolean;
  mode: WorkerMode;
  projectIds: string[];
  intervalMinutes: number;
  agentId: string | null;
  maxParallelReviews: number;
}

export type WorkerActivityKind = "check" | "review-started" | "review-finished" | "merged" | "merge-failed" | "fix-task-created" | "fix-task-rewritten" | "base-updated" | "needs-person" | "task-rescued" | "task-retried" | "task-decided";

export interface WorkerActivity {
  at: string;
  kind: WorkerActivityKind;
  pullRequest: string | null;
  url: string | null;
  detail: string;
  runId: string | null;
  durationMs: number | null;
  costUsd: number | null;
}

export type WorkerKind = "pull-requests" | "tasks";

export interface WorkerInfo extends WorkerSettings {
  kind: WorkerKind;
  name: string;
  team: string;
  description: string;
  lastCheckedAt: string | null;
  activeReviews: Array<{ pullRequest: string; runId: string; startedAt: string | null }>;
  isRunning: boolean;
}

export type WorktreeDeletionResult =
  | { outcome: "deleted"; branch: string }
  | { outcome: "needs-confirmation"; reason: "unmerged-branch"; branch: string };

export type DaemonMethodName = keyof DaemonMethods;

export const DAEMON_METHOD_NAMES = [
  "listSkills",
  "listAgents",
  "saveAgent",
  "deleteAgent",
  "listWorkflows",
  "saveWorkflow",
  "deleteWorkflow",
  "getTeamFile",
  "setTeamFile",
  "listIssueSources",
  "saveIssueSource",
  "deleteIssueSource",
  "pollIssueSource",
  "listTasks",
  "createTask",
  "checkTask",
  "updateTask",
  "resubmitTask",
  "startTasks",
  "stopTasks",
  "holdTasks",
  "approveTask",
  "passTask",
  "archiveTasks",
  "listPullRequestReviews",
  "saveWorkerSettings",
  "listWorkerActivity",
  "confirmPullRequestSetup",
  "reviewPullRequestsNow",
  "runWorkerNow",
  "unarchiveTasks",
  "rejectTask",
  "closeTaskDoneElsewhere",
  "requestTaskChanges",
  "reopenTask",
  "answerTask",
  "getTaskDocuments",
  "summarizeTaskOnOpen",
  "summarizeTaskCard",
  "listWorkspaces",
  "createWorkspace",
  "addWorkspaceRepo",
  "getWorkspaceContext",
  "saveWorkspaceContext",
  "saveWorkspaceSkills",
  "listProjects",
  "addProject",
  "listRuns",
  "createRun",
  "stopRun",
  "getRunEvents",
  "getRunDiff",
  "deleteRunWorktree",
  "shutdown",
  "getDaemonInfo",
  "getUpdateReadiness",
  "holdNewWork",
  "resumeAfterUsageLimit",
  "mergeRun",
  "getSweepReport",
  "runSweep",
  "getStorageUsage",
  "setMaxConcurrentRuns",
  "deleteTask",
  "clearStorage",
] as const satisfies readonly DaemonMethodName[];

export function isDaemonMethodName(value: unknown): value is DaemonMethodName {
  return typeof value === "string" && (DAEMON_METHOD_NAMES as readonly string[]).includes(value);
}

export interface DaemonRequest {
  id: number;
  method: DaemonMethodName;
  params: unknown;
}

export type DaemonResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

export type DaemonNotification =
  | { notification: "run-updated"; run: Run }
  | { notification: "run-event"; runId: string; event: RunEvent }
  | { notification: "task-updated"; task: Task }
  | { notification: "task-deleted"; taskId: string; runIds: string[] }
  | { notification: "pull-request-reviews-updated"; reviews: PullRequestReview[] };

export type DaemonMessage = DaemonResponse | DaemonNotification;

export function buildDaemonPipePath(username: string): string {
  return `\\\\.\\pipe\\agent-fleet-${username}`;
}
