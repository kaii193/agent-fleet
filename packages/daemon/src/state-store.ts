import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentProfile, IssueSource, Project, RepositorySettings, Run, SetupConfirmation, Task, WorkerSettings, Workflow, Workspace } from "@agent-fleet/shared";
import { DEFAULT_EXCLUSIVE_PATHS } from "@agent-fleet/shared";
import { z } from "zod";
import { convertObsoleteTasks } from "./state-migration.ts";

export interface DaemonState {
  workspaces: Workspace[];
  projects: Project[];
  runs: Run[];
  tasks: Task[];
  agents: AgentProfile[];
  workflows: Workflow[];
  issueSources: IssueSource[];
  teamFile: string | null;
  repositorySettings: RepositorySettings[];
  maxConcurrentRuns?: number | null | undefined;
  pausedUntil?: string | null | undefined;
  workerSettings?: WorkerSettings[] | undefined;
  setupConfirmations?: SetupConfirmation[] | undefined;
}

export class CorruptStateError extends Error {
  override name = "CorruptStateError";
}

const projectSchema = z.object({ id: z.string(), name: z.string(), repoPath: z.string() });

const runSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  prompt: z.string(),
  worktreeName: z.string(),
  status: z.enum(["queued", "running", "succeeded", "failed", "stopped", "interrupted"]),
  createdAt: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  sessionId: z.string().nullable(),
  worktreePath: z.string().nullable(),
  baseCommit: z.string().nullable(),
  totalCostUsd: z.number().nullable(),
  permissionDenialCount: z.number(),
  failureReason: z.string().nullable(),
  lastActivity: z.string().nullable().default(null),
  mergedInto: z.string().nullable().default(null),
  mergeState: z.enum(["waiting", "resolving", "merged", "needs-you"]).nullable().default(null),
  mergeNote: z.string().nullable().default(null),
  resolvesRunId: z.string().nullable().default(null),
  taskId: z.string().nullable().default(null),
  role: z.enum(["adhoc", "plan", "dev", "review", "resolve", "supervise", "diagnose", "pr-review"]).default("adhoc"),
  agentId: z.string().nullable().default(null),
  instructions: z.string().nullable().default(null),
  goalRounds: z.number().nullable().default(null),
  goalOutcome: z.enum(["met", "not-met"]).nullable().default(null),
  goalFeedbackCount: z.number().default(0),
  goalFeedback: z.string().nullable().default(null),
  usageLimitResetAt: z.string().nullable().optional(),
  extraDirs: z.array(z.string()).default([]),
  model: z.string().nullable().optional(),
  resumeSessionId: z.string().nullable().optional(),
  watchdog: z.object({ kind: z.enum(["repeating", "no-progress", "no-result", "oscillating", "run-cap", "task-hours", "silent"]), detail: z.string() }).nullable().optional(),
  pid: z.number().int().nullable().optional(),
  spawnedAt: z.string().nullable().optional(),
  modelUsed: z.string().nullable().optional(),
  sleptMs: z.number().optional(),
  resumedAt: z.array(z.string()).default([]),
  isResumePending: z.boolean().default(false),
  lastSeenAt: z.string().nullable().default(null),
  stopRequestedAt: z.string().nullable().default(null),
  replacesRunId: z.string().nullable().default(null),
  restoreCommit: z.string().nullable().default(null),
});

const reviewVerdictSchema = z.enum(["blocking", "clear"]);

const ledgerRoundSchema = z.object({
  round: z.number(),
  at: z.string(),
  diffHash: z.record(z.string(), z.string()).default({}),
  files: z.record(z.string(), z.array(z.string())).default({}),
  failures: z.array(z.string()).default([]),
  passing: z.array(z.string()).default([]),
  met: z.array(z.string()).default([]),
  notMet: z.array(z.string()).default([]),
  verdict: reviewVerdictSchema.nullable().default(null),
  snapshots: z.record(z.string(), z.string()).default({}),
  hasHandoff: z.boolean().default(false),
  judgement: z.string().default(""),
  stuckRun: z.string().nullable().optional(),
  tried: z.array(z.string()).optional(),
});

const taskQuestionSchema = z.object({
  id: z.string(),
  question: z.string(),
  assumed: z.string(),
  impact: z.enum(["low", "high", "owner"]),
  status: z.enum(["assumed", "open", "answered"]),
  answer: z.string().nullable().default(null),
  round: z.number().default(0),
});

const taskBudgetSchema = z.object({ rounds: z.number().int().min(1).max(100), hours: z.number().positive().max(168), costUsd: z.number().positive().nullable().default(null) });

export const antiStuckSchema = z.object({
  policy: z.enum(["enforce", "shadow"]).default("enforce"),
  budget: taskBudgetSchema.default({ rounds: 8, hours: 6, costUsd: null }),
  readyChecks: z.array(z.object({ command: z.string().min(1), start: z.string().min(1).nullable().default(null), waitSeconds: z.number().int().min(1).max(600).default(60) })).default([]),
  escalationModel: z.string().min(1).nullable().default(null),
  exclusivePaths: z.array(z.string().min(1)).default([...DEFAULT_EXCLUSIVE_PATHS]),
  installCommand: z.string().min(1).nullable().default(null),
  resumeSessions: z.boolean().default(false),
  probeAcceptance: z.boolean().default(true),
  watchdog: z
    .object({
      repeatLimit: z.number().int().min(2).max(100).default(5),
      noProgressMinutes: z.number().int().min(0).max(24 * 60).default(30),
      noResultMinutes: z.number().int().min(0).max(24 * 60).default(45),
      activeMinutes: z.number().int().min(0).max(24 * 60).default(90),
      maxTurns: z.number().int().min(1).nullable().default(null),
    })
    .default({ repeatLimit: 5, noProgressMinutes: 30, noResultMinutes: 45, activeMinutes: 90, maxTurns: null }),
  handoverGate: z.boolean().default(true),
  rerunAcceptance: z.boolean().default(true),
  requireProofFiles: z.boolean().default(true),
  protectedPaths: z.array(z.string().min(1).max(200)).max(50).default([]),
  codeReview: z.boolean().default(true),
  codeReviewModel: z.string().min(1).nullable().default(null),
});

const workspaceSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  repos: z.array(z.object({ projectId: z.string(), role: z.string(), hint: z.string() })),
  sharedSkills: z.array(z.string()).default([]),
  contextPath: z.string().nullable().default(null),
  claudeMdExcludes: z.array(z.string()).default([]),
});

const agentRoleSchema = z.enum(["plan", "dev", "review", "supervise"]);
const stepRoleSchema = z.enum(["plan", "dev", "review"]);

const agentSchema = z.object({
  id: z.string(),
  name: z.string(),
  role: agentRoleSchema,
  model: z.string().nullable(),
  skills: z.array(z.string()),
  instructions: z.string(),
  projectIds: z.array(z.string()).default([]),
  commandAllowlist: z.array(z.string()).default([]),
});

const workflowStepSchema = z.object({ role: stepRoleSchema, agentId: z.string(), waitForApproval: z.boolean() });

const workflowSchema = z.object({ id: z.string(), name: z.string(), steps: z.array(workflowStepSchema) });

const landingPullRequestSchema = z.object({
  setupTodos: z.array(z.string()),
  isDraft: z.boolean(),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]),
  checks: z.enum(["passing", "failing", "pending", "none"]),
  failingChecks: z.array(z.string()),
  checkedAt: z.string(),
});

const taskRescueAttemptSchema = z.object({ at: z.string(), verdict: z.enum(["rewrite-proof", "fix-command", "decide", "retry", "person-part"]), stoppedBecause: z.string(), reason: z.string() });

const taskRescueGiveUpSchema = z.object({ code: z.enum(["out-of-rescues", "left", "worker-error"]), rootCause: z.string(), why: z.string(), needed: z.string(), rescues: z.number().int().min(0), at: z.string() });
const taskCardSummarySchema = z.object({
  note: z.object({ kind: z.enum(["setup", "pull-request", "stopped", "needs-input", "rescue"]), items: z.array(z.string()) }),
  what: z.string(),
  todo: z.string(),
  groups: z.array(z.array(z.number().int().min(0))),
});

const taskSchema = z.object({
  id: z.string(),
  homeProjectId: z.string(),
  title: z.string(),
  description: z.string(),
  stage: z.enum(["on-hold", "backlog", "checking", "needs-input", "planning", "awaiting-approval", "developing", "reviewing", "landing", "done", "failed", "rejected", "not-needed"]),
  priority: z.enum(["P0", "P1", "P2", "P3"]).default("P2"),
  risk: z.enum(["low", "medium", "high"]).nullable().default(null),
  dependsOn: z.array(z.string()).default([]),
  waitForMerge: z.boolean().default(false),
  stack: z.object({ taskId: z.string(), prUrl: z.string(), branch: z.string(), head: z.string().nullable().default(null), closedAt: z.string().nullable().default(null) }).nullable().default(null),
  dependencyWait: z.object({ finish: z.array(z.string()), merge: z.array(z.string()), reason: z.string().nullable().default(null) }).nullable().default(null),
  mode: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("auto") }),
      z.object({ kind: z.literal("workflow"), workflowId: z.string() }),
      z.object({ kind: z.literal("goal-only"), review: z.boolean() }),
    ])
    .default({ kind: "auto" }),
  checkRunId: z.string().nullable().default(null),
  readinessNote: z.string().nullable().default(null),
  reviewRound: z.number().default(0),
  fixRunIds: z.array(z.string()).default([]),
  commitTitle: z.string().nullable().default(null),
  targetBranch: z.string().nullable().default(null),
  parentId: z.string().nullable().default(null),
  integrationBranch: z.string().nullable().default(null),
  fixesPullRequest: z.object({ url: z.string(), branch: z.string(), mergeBase: z.string().nullable().default(null), previousHead: z.string().nullable().default(null) }).nullable().default(null),
  followsPullRequest: z.string().nullable().default(null),
  closure: z
    .object({
      kind: z.enum(["pull-request-merged", "pull-request-closed", "done-elsewhere", "replaced"]),
      closedBy: z.enum(["agent-fleet", "app-user", "mcp-user"]),
      reference: z.discriminatedUnion("kind", [z.object({ kind: z.literal("commit"), commit: z.string() }), z.object({ kind: z.literal("pull-request"), url: z.string() })]),
      at: z.string(),
    })
    .nullable()
    .default(null),
  diagnosisCount: z.number().int().min(0).default(0),
  isUnclear: z.boolean().default(false),
  failureKind: z.enum(["code", "conflict", "environment", "permission", "spec"]).nullable().default(null),
  diagnosisNote: z.string().nullable().default(null),
  failureSummary: z.string().nullable().default(null),
  descriptionSummary: z.string().nullable().default(null),
  reviewSummary: z.string().nullable().default(null),
  passedSteps: z.array(z.string()).default([]),
  archivedAt: z.string().nullable().default(null),
  recovery: z.object({ kind: z.enum(["goal", "review", "landing"]), reason: z.string(), runId: z.string().nullable() }).nullable().default(null),
  landings: z
    .array(
      z.object({
        projectId: z.string(),
        branch: z.string(),
        prUrl: z.string().nullable(),
        autoMerge: z.boolean(),
        state: z.enum(["local", "open", "merged", "closed"]),
        note: z.string().nullable(),
        openedAt: z.string().nullable().default(null),
        settledAt: z.string().nullable().default(null),
        agentHead: z.string().nullable().optional(),
        changedByPerson: z.boolean().nullable().optional(),
        pullRequest: landingPullRequestSchema.nullable().default(null),
      }),
    )
    .default([]),
  workflowName: z.string().default(""),
  steps: z.array(workflowStepSchema).default([]),
  stepIndex: z.number().default(0),
  reviewVerdict: z.enum(["blocking", "clear"]).nullable().default(null),
  goal: z.object({ condition: z.string(), rounds: z.number() }).nullable().default(null),
  source: z.object({ kind: z.literal("github-issue"), number: z.number(), url: z.string() }).nullable().default(null),
  planRunIds: z.array(z.string()),
  planPath: z.string().nullable(),
  repoOrder: z.array(z.array(z.string())),
  devRunIds: z.array(z.string()),
  devStepIndex: z.number(),
  reviewRunId: z.string().nullable(),
  reviewPath: z.string().nullable(),
  revisionNote: z.string().nullable(),
  reopenNote: z.string().nullable().default(null),
  needsPerson: z.string().nullable().default(null),
  handoverGaps: z
    .array(z.object({ code: z.enum(["no-proof", "no-criteria", "spec", "uncovered", "lands-locally", "rescuer-off", "no-developer", "refused-command", "proof-plan"]), count: z.number().int(), detail: z.string(), reason: z.string(), todo: z.string(), items: z.array(z.string()) }))
    .optional(),
  criteria: z.array(z.string()).default([]),
  personTodos: z.array(z.string()).default([]),
  proofChecks: z.array(z.object({ criterion: z.string(), strength: z.enum(["rerun", "weak", "failed"]), command: z.string().nullable(), detail: z.string(), files: z.array(z.string()).optional() })).optional(),
  suspectChanges: z.array(z.string()).optional(),
  reopenedAt: z.string().nullable().optional(),
  proofPlan: z.array(z.object({ criterion: z.string(), command: z.string().nullable(), status: z.enum(["fails", "passes", "cannot-run", "none", "manual", "unwritten", "broken", "gate"]), detail: z.string() })).optional(),
  specEscape: z.object({ at: z.string(), reason: z.string() }).nullable().optional(),
  qcCarried: z.array(z.string()).optional(),
  qcFinalPass: z.boolean().optional(),
  codeReviewRunId: z.string().nullable().optional(),
  codeReviewed: z.boolean().optional(),
  codeReviewBlocks: z.number().int().optional(),
  reviewReturns: z.object({ count: z.number().int(), places: z.array(z.string()), commands: z.array(z.string()), isRerun: z.boolean(), by: z.enum(["qc", "code"]), isDiagnosed: z.boolean().optional() }).nullable().optional(),
  missingReports: z.object({ codeReview: z.number().int(), qc: z.number().int() }).optional(),
  isCodeUnreviewed: z.boolean().optional(),
  preChecked: z.object({ commitTitle: z.string().nullable(), proofs: z.array(z.string().nullable()), checkedAt: z.string() }).nullable().optional(),
  isChecking: z.boolean().default(false),
  interruption: z.object({ at: z.string(), runIds: z.array(z.string()) }).nullable().default(null),
  isStoppedByPerson: z.boolean().default(false),
  acceptance: z.array(z.string()).default([]),
  verification: z.object({ passed: z.boolean(), path: z.string(), at: z.string(), failures: z.array(z.string()), repeats: z.number(), fingerprints: z.array(z.string()).optional(), passing: z.array(z.string()).optional() }).nullable().default(null),
  decisions: z.array(z.object({ by: z.enum(["person", "rescue-worker", "evaluator", "planner"]), note: z.string(), reason: z.string().nullable().default(null), at: z.string() })).default([]),
  failureReason: z.string().nullable(),
  isRetryable: z.boolean().default(false),
  retryCount: z.number().int().min(0).default(0),
  isChecked: z.boolean().default(false),
  isHeld: z.boolean().default(false),
  spent: z.object({ rounds: z.number(), runs: z.number(), costUsd: z.number(), activeMs: z.number(), granted: z.number() }).default({ rounds: 0, runs: 0, costUsd: 0, activeMs: 0, granted: 0 }),
  budget: taskBudgetSchema.nullable().default(null),
  ledger: z.array(ledgerRoundSchema).default([]),
  diagnosesUsed: z.number().int().min(0).default(0),
  ladderStep: z.number().int().min(0).default(0),
  nextAttemptAt: z.string().nullable().optional(),
  stopKind: z.enum(["budget", "stalled", "oscillating", "blocked", "environment", "permission", "question", "probe", "not-ready"]).nullable().default(null),
  questions: z.array(taskQuestionSchema).default([]),
  claims: z.array(z.string()).default([]),
  roundNote: z.string().nullable().default(null),
  todayCheck: z.string().nullable().default(null),
  pendingSnapshots: z.record(z.string(), z.string()).default({}),
  installedWorktrees: z.array(z.string()).default([]),
  rescueAttempts: z.array(taskRescueAttemptSchema).default([]),
  rescueFailures: z.number().int().min(0).default(0),
  rescueGaveUp: taskRescueGiveUpSchema.nullable().default(null),
  cardSummary: taskCardSummarySchema.nullable().default(null),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const stateSchema = z.object({
  workerSettings: z
    .array(z.object({ id: z.string(), isEnabled: z.boolean(), mode: z.enum(["shadow", "merge"]).default("shadow"), projectIds: z.array(z.string()), intervalMinutes: z.number().int().min(1).max(1440), agentId: z.string().nullable(), maxParallelReviews: z.number().int().min(1).max(16).default(1) }))
    .optional(),
  maxConcurrentRuns: z.number().int().min(1).max(16).nullable().optional(),
  pausedUntil: z.string().nullable().optional(),
  tasks: z.array(taskSchema).default([]),
  agents: z.array(agentSchema).default([]),
  workflows: z.array(workflowSchema).default([]),
  teamFile: z.string().nullable().default(null),
  repositorySettings: z
    .array(
      z.object({
        projectId: z.string(),
        linkPaths: z.array(z.string()),
        setupCommands: z.array(z.string()).default([]),
        gates: z.array(z.string()).default([]),
        reviewRounds: z.number().default(20),
        landing: z.enum(["local", "pr", "pr-auto-merge"]).default("local"),
        targetBranch: z.string().nullable().default(null),
        allowedTargetBranches: z.array(z.string()).default([]),
        mergeMethod: z.enum(["squash", "merge", "rebase"]).default("squash"),
        testAccounts: z.array(z.object({ who: z.string(), loginEnv: z.string(), passwordEnv: z.string() })).default([]),
        pullRequestRules: z
          .object({
            titlePattern: z.string().nullable().default(null),
            branchPattern: z.string().nullable().default(null),
            bodyPattern: z.string().nullable().default(null),
            protectedPaths: z.array(z.string()).default([]),
            changeRequestFile: z.string().nullable().default(null),
          })
          .optional(),
        antiStuck: antiStuckSchema.optional(),
      }),
    )
    .default([]),
  issueSources: z
    .array(
      z.object({
        projectId: z.string(),
        label: z.string(),
        workflowId: z.string(),
        isEnabled: z.boolean(),
        lastPolledAt: z.string().nullable(),
        lastError: z.string().nullable(),
        importedCount: z.number(),
      }),
    )
    .default([]),
  workspaces: z.array(workspaceSchema).default([]),
  setupConfirmations: z.array(z.object({ url: z.string(), projectId: z.string(), items: z.array(z.string()), confirmedBy: z.string(), confirmedAt: z.string() })).default([]),
  projects: z.array(projectSchema),
  runs: z.array(runSchema),
});

const BACKUP_HASH_LENGTH = 12;
const EMPTY_STATE: DaemonState = { workspaces: [], projects: [], runs: [], tasks: [], agents: [], workflows: [], issueSources: [], teamFile: null, repositorySettings: [], setupConfirmations: [] };

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readStateFile(filePath: string): Promise<string | undefined> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}

function parseState(filePath: string, text: string): DaemonState {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new CorruptStateError(`State file ${filePath} is not valid JSON`, { cause: error });
  }
  const parsed = stateSchema.safeParse(json);
  if (!parsed.success) {
    throw new CorruptStateError(`State file ${filePath} has an unexpected shape: ${parsed.error.message}`);
  }
  return parsed.data;
}

function conversionBackupPath(filePath: string, text: string): string {
  const contentHash = createHash("sha256").update(text).digest("hex").slice(0, BACKUP_HASH_LENGTH);
  return `${filePath}.before-not-needed-${contentHash}.bak`;
}

export class StateStore {
  private readonly filePath: string;
  private writeQueueTail: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  async load(): Promise<DaemonState> {
    const text = await readStateFile(this.filePath);
    if (text === undefined) return EMPTY_STATE;
    const { state, convertedCount } = convertObsoleteTasks(parseState(this.filePath, text));
    if (convertedCount > 0) await copyFile(this.filePath, conversionBackupPath(this.filePath, text));
    return state;
  }

  save(state: DaemonState): Promise<void> {
    const write = this.writeQueueTail.then(() => this.writeAtomically(state));
    const continueQueueEvenIfThisWriteFailed = () => undefined;
    this.writeQueueTail = write.then(continueQueueEvenIfThisWriteFailed, continueQueueEvenIfThisWriteFailed);
    return write;
  }

  private async writeAtomically(state: DaemonState): Promise<void> {
    const temporaryPath = `${this.filePath}.tmp`;
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(temporaryPath, JSON.stringify(state, null, 2), "utf8");
    await rename(temporaryPath, this.filePath);
  }
}
