import { basename } from "node:path";
import type {
  RunMergeResult,
  DaemonInfo,
  DaemonNotification,
  Project,
  Run,
  RunEvent,
  Workspace,
  WorkspaceContext,
  WorktreeDeletionResult,
} from "@agent-fleet/shared";
import { buildClaudeArgs } from "./claude-command.ts";
import type { GitClient } from "./git.ts";
import { describeRunActivity } from "./run-activity.ts";
import type { RunContextFiles } from "./run-context.ts";
import type { RunLog } from "./run-log.ts";
import { addRepoToWorkspace, buildWorkspace, findWorkspaceOfProject, workspaceContextPath } from "./workspaces.ts";
import { classifyRunOutcome, type ReportedResult } from "./run-outcome.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "./run-executor.ts";
import type { DaemonState, StateStore } from "./state-store.ts";
import type { RunMergeInput } from "./run-merge.ts";
import type { WorktreeLocation } from "./worktree-cleanup.ts";

export interface AgentSettings {
  executable: string;
  allowedTools: readonly string[];
  maxTurns: number;
  maxBudgetUsd: number;
  model: string | null;
}

export interface OrchestratorDependencies {
  store: Pick<StateStore, "load" | "save">;
  runLog: Pick<RunLog, "append" | "close" | "read">;
  git: GitClient;
  startRun: (input: StartClaudeRunInput) => ClaudeRunHandle;
  computeWorktreeDiff: (worktreePath: string, baseCommit: string) => Promise<string>;
  deleteWorktree: (location: WorktreeLocation, isUnmergedBranchConfirmed: boolean) => Promise<WorktreeDeletionResult>;
  mergeRun: (input: RunMergeInput) => Promise<RunMergeResult>;
  contextFiles: RunContextFiles;
  agent: AgentSettings;
  maxConcurrentRuns: number;
  notify: (notification: DaemonNotification) => void;
  reportError: (message: string, error: unknown) => void;
  now: () => Date;
  createId: () => string;
}

export class OrchestratorError extends Error {
  override name = "OrchestratorError";
}

interface ActiveRun {
  handle: ClaudeRunHandle | null;
  isStopRequested: boolean;
  reportedResult: ReportedResult | null;
}

const MAX_PROMPT_LENGTH = 20_000;
const MERGE_SUMMARY_LENGTH = 60;

function summarizeForCommit(prompt: string): string {
  const firstLine = prompt.split("\n").find((line) => line.trim().length > 0)?.trim() ?? "";
  return firstLine.length <= MERGE_SUMMARY_LENGTH ? firstLine : `${firstLine.slice(0, MERGE_SUMMARY_LENGTH)}…`;
}
const INTERRUPTED_REASON = "The daemon stopped while this run was active";

function isSameRepoPath(left: string, right: string): boolean {
  const normalize = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return normalize(left) === normalize(right);
}

export class RunOrchestrator {
  private readonly deps: OrchestratorDependencies;
  private readonly projects: Project[];
  private readonly runs: Map<string, Run>;
  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly mergeQueueByRepo = new Map<string, Promise<unknown>>();
  private workspaces: Workspace[];

  private constructor(deps: OrchestratorDependencies, state: DaemonState) {
    this.deps = deps;
    this.workspaces = [...state.workspaces];
    this.projects = [...state.projects];
    this.runs = new Map(state.runs.map((run) => [run.id, run]));
  }

  static async create(deps: OrchestratorDependencies): Promise<RunOrchestrator> {
    const orchestrator = new RunOrchestrator(deps, await deps.store.load());
    await orchestrator.markActiveRunsInterrupted();
    orchestrator.startQueuedRuns();
    return orchestrator;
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

  listProjects(): Project[] {
    return [...this.projects];
  }

  listRuns(): Run[] {
    return [...this.runs.values()];
  }

  describeDaemon(): DaemonInfo {
    const { agent, maxConcurrentRuns } = this.deps;
    return {
      maxConcurrentRuns,
      agent: { model: agent.model, allowedTools: [...agent.allowedTools], maxTurns: agent.maxTurns, maxBudgetUsd: agent.maxBudgetUsd },
    };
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

  async mergeRun(runId: string): Promise<RunMergeResult> {
    const run = this.requireRun(runId);
    if (run.status === "queued" || run.status === "running") {
      throw new OrchestratorError(`Run ${runId} is ${run.status}; wait for it to finish before merging`);
    }
    if (!run.worktreePath) throw new OrchestratorError(`Run ${runId} has no worktree to merge`);
    const project = this.requireProject(run.projectId);
    const input: RunMergeInput = {
      repoPath: project.repoPath,
      worktreePath: run.worktreePath,
      worktreeName: run.worktreeName,
      summary: summarizeForCommit(run.prompt),
    };

    const result = await this.runAfterPreviousMerge(project.repoPath, () => this.deps.mergeRun(input));
    if (result.outcome === "merged" || result.outcome === "nothing-to-merge") {
      this.updateRun(runId, { mergedInto: result.integrationBranch });
      await this.persist();
    }
    return result;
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
    const run: Run = {
      id,
      projectId,
      prompt: trimmedPrompt,
      worktreeName: `run-${id}`,
      status: "queued",
      createdAt: this.deps.now().toISOString(),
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
    };
    this.runs.set(id, run);
    this.deps.notify({ notification: "run-updated", run });
    await this.persist();
    this.startQueuedRuns();
    return this.requireRun(id);
  }

  async stopRun(runId: string): Promise<Run> {
    const run = this.requireRun(runId);

    if (run.status === "queued") {
      const stopped = this.updateRun(runId, { status: "stopped", finishedAt: this.deps.now().toISOString() });
      await this.persist();
      return stopped;
    }

    const active = this.activeRuns.get(runId);
    if (run.status !== "running" || !active) {
      throw new OrchestratorError(`Run ${runId} is ${run.status} and cannot be stopped`);
    }

    active.isStopRequested = true;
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

  private async markActiveRunsInterrupted(): Promise<void> {
    const runsLeftRunning = this.listRuns().filter((run) => run.status === "running");
    if (runsLeftRunning.length === 0) return;

    const finishedAt = this.deps.now().toISOString();
    for (const run of runsLeftRunning) {
      this.updateRun(run.id, { status: "interrupted", finishedAt, failureReason: INTERRUPTED_REASON });
    }
    await this.persist();
  }

  private startQueuedRuns(): void {
    for (const run of this.runs.values()) {
      if (this.activeRuns.size >= this.deps.maxConcurrentRuns) return;
      if (run.status !== "queued") continue;
      this.launchRun(run.id);
    }
  }

  private launchRun(runId: string): void {
    this.activeRuns.set(runId, { handle: null, isStopRequested: false, reportedResult: null });
    this.updateRun(runId, { status: "running", startedAt: this.deps.now().toISOString() });
    this.executeRun(runId).catch((error: unknown) => this.failRunAfterError(runId, error));
  }

  private async executeRun(runId: string): Promise<void> {
    const run = this.requireRun(runId);
    const project = this.requireProject(run.projectId);
    const baseCommit = await this.deps.git.readHeadCommit(project.repoPath);
    this.updateRun(runId, { baseCommit });

    const active = this.requireActiveRun(runId);
    if (active.isStopRequested) {
      await this.finishRun(runId, { outcome: "exited", exitCode: null, stderrTail: "" });
      return;
    }

    const { agent } = this.deps;
    const workspace = findWorkspaceOfProject(this.workspaces, project.id);
    const contextFile = await this.deps.contextFiles.prepareRunContext(runId, workspace, project);
    const args = buildClaudeArgs({
      worktreeName: run.worktreeName,
      allowedTools: agent.allowedTools,
      maxTurns: agent.maxTurns,
      maxBudgetUsd: agent.maxBudgetUsd,
      ...(agent.model ? { model: agent.model } : {}),
      ...(contextFile ? { appendSystemPromptFile: contextFile } : {}),
    });
    active.handle = this.deps.startRun({
      executable: agent.executable,
      args,
      cwd: project.repoPath,
      prompt: run.prompt,
      onEvent: (event) => this.recordEvent(runId, event),
    });

    await this.finishRun(runId, await active.handle.finished);
  }

  private recordEvent(runId: string, event: RunEvent): void {
    this.deps.runLog.append(runId, event);
    this.deps.notify({ notification: "run-event", runId, event });

    const activity = describeRunActivity(event);
    const patch: Partial<Run> = activity ? { lastActivity: activity } : {};

    if (event.kind === "session-started") {
      this.updateRun(runId, { ...patch, sessionId: event.sessionId, worktreePath: event.cwd });
      this.persist().catch((error: unknown) => this.deps.reportError(`Failed to save state for run ${runId}`, error));
      return;
    }
    if (event.kind === "permission-denied") {
      this.updateRun(runId, { ...patch, permissionDenialCount: this.requireRun(runId).permissionDenialCount + 1 });
      return;
    }
    if (event.kind === "result") {
      this.requireActiveRun(runId).reportedResult = { isError: event.isError, subtype: event.subtype };
      this.updateRun(runId, { ...patch, totalCostUsd: event.totalCostUsd, sessionId: event.sessionId });
      return;
    }
    if (activity) this.updateRun(runId, patch);
  }

  private async finishRun(runId: string, exit: ClaudeRunExit): Promise<void> {
    const active = this.requireActiveRun(runId);
    this.activeRuns.delete(runId);
    await this.deps.runLog.close(runId);

    const outcome = classifyRunOutcome(exit, active.isStopRequested, active.reportedResult);
    this.updateRun(runId, { ...outcome, finishedAt: this.deps.now().toISOString() });
    await this.persist();
    this.startQueuedRuns();
  }

  private failRunAfterError(runId: string, error: unknown): void {
    this.deps.reportError(`Run ${runId} failed unexpectedly`, error);
    this.activeRuns.delete(runId);
    const message = error instanceof Error ? error.message : String(error);
    this.updateRun(runId, { status: "failed", failureReason: message, finishedAt: this.deps.now().toISOString() });
    this.deps.runLog
      .close(runId)
      .then(() => this.persist())
      .catch((closeError: unknown) => this.deps.reportError(`Failed to record failure of run ${runId}`, closeError))
      .finally(() => this.startQueuedRuns());
  }

  private updateRun(runId: string, patch: Partial<Run>): Run {
    const next: Run = { ...this.requireRun(runId), ...patch };
    this.runs.set(runId, next);
    this.deps.notify({ notification: "run-updated", run: next });
    return next;
  }

  private persist(): Promise<void> {
    return this.deps.store.save({ workspaces: this.listWorkspaces(), projects: [...this.projects], runs: this.listRuns() });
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
