import { MAX_CARD_NOTE_ITEM_LENGTH, MAX_CARD_NOTE_ITEMS, type DaemonMethodName, type DaemonMethods } from "@agent-fleet/shared";
import { z } from "zod";
import type { RunOrchestrator } from "./orchestrator.ts";

export class InvalidParamsError extends Error {
  override name = "InvalidParamsError";
}

type TypedHandlers = { [Method in DaemonMethodName]: (params: unknown) => Promise<DaemonMethods[Method]["result"]> };

const noParamsSchema = z.object({}).optional();
const addProjectSchema = z.object({ repoPath: z.string() });
const createRunSchema = z.object({ projectId: z.string(), prompt: z.string() });
const runIdSchema = z.object({ runId: z.string() });
const deleteWorktreeSchema = z.object({ runId: z.string(), isUnmergedBranchConfirmed: z.boolean() });
const MAX_WORKSPACE_CONTEXT_LENGTH = 200_000;
const createWorkspaceSchema = z.object({ name: z.string(), rootPath: z.string().min(1) });
const addWorkspaceRepoSchema = z.object({ workspaceId: z.string(), projectId: z.string(), role: z.string(), hint: z.string() });
const workspaceIdSchema = z.object({ workspaceId: z.string() });
const saveWorkspaceContextSchema = z.object({ workspaceId: z.string(), content: z.string().max(MAX_WORKSPACE_CONTEXT_LENGTH) });
const MAX_GOAL_LENGTH = 4000;
const MAX_GOAL_ROUNDS = 30;
const taskDraftShape = {
  title: z.string(),
  description: z.string(),
  goal: z.object({ condition: z.string().trim().min(1).max(MAX_GOAL_LENGTH), rounds: z.number().int().min(1).max(MAX_GOAL_ROUNDS) }).nullable(),
  acceptance: z.array(z.string().max(500)).max(10).default([]),
  mode: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("auto") }),
    z.object({ kind: z.literal("workflow"), workflowId: z.string() }),
    z.object({ kind: z.literal("goal-only"), review: z.boolean() }),
  ]),
  priority: z.enum(["P0", "P1", "P2", "P3"]),
  risk: z.enum(["low", "medium", "high"]).nullable(),
  dependsOn: z.array(z.string()).max(50),
  waitForMerge: z.boolean().optional(),
  targetBranch: z.string().max(200).nullable().default(null),
  parentId: z.string().nullable().default(null),
  integrationBranch: z.string().max(200).nullable().default(null),
};
const intakeCheckSchema = z.object({ commitTitle: z.string().max(200).nullable(), proofs: z.array(z.string().max(500).nullable()).max(50), checkedAt: z.string() });
const createTaskSchema = z.object({ homeProjectId: z.string(), ...taskDraftShape, hold: z.boolean().default(false), checked: intakeCheckSchema.nullable().default(null) });
const checkTaskSchema = z.object({ homeProjectId: z.string(), ...taskDraftShape, proofs: z.array(z.string().max(500).nullable()).max(50).default([]) });
const updateTaskSchema = z.object({ taskId: z.string(), draft: z.object(taskDraftShape) });
const agentRoleSchema = z.enum(["plan", "dev", "review"]);
const MAX_SKILLS_PER_AGENT = 50;
const MAX_WORKFLOW_STEPS = 3;
const saveAgentSchema = z.object({
  agent: z.object({
    id: z.string().nullable(),
    name: z.string(),
    role: agentRoleSchema,
    model: z.string().nullable(),
    skills: z.array(z.string()).max(MAX_SKILLS_PER_AGENT),
    instructions: z.string(),
    projectIds: z.array(z.string()),
    commandAllowlist: z.array(z.string()).max(MAX_SKILLS_PER_AGENT),
  }),
});
const summarizeTaskCardSchema = z.object({
  taskId: z.string(),
  note: z.object({ kind: z.enum(["setup", "pull-request", "stopped", "needs-input", "rescue"]), items: z.array(z.string().min(1).max(MAX_CARD_NOTE_ITEM_LENGTH)).min(1).max(MAX_CARD_NOTE_ITEMS) }),
});
const saveWorkspaceSkillsSchema = z.object({ workspaceId: z.string(), skills: z.array(z.string()).max(MAX_SKILLS_PER_AGENT) });
const agentIdSchema = z.object({ agentId: z.string() });
const saveWorkflowSchema = z.object({
  workflow: z.object({
    id: z.string().nullable(),
    name: z.string(),
    steps: z.array(z.object({ role: agentRoleSchema, agentId: z.string(), waitForApproval: z.boolean() })).max(MAX_WORKFLOW_STEPS),
  }),
});
const workflowIdSchema = z.object({ workflowId: z.string() });
const saveIssueSourceSchema = z.object({ source: z.object({ projectId: z.string(), label: z.string(), workflowId: z.string(), isEnabled: z.boolean() }) });
const projectIdSchema = z.object({ projectId: z.string() });
const setTeamFileSchema = z.object({ path: z.string().trim().min(1).nullable() });
const taskIdSchema = z.object({ taskId: z.string() });
const workerSettingsSchema = z.object({
  id: z.string().min(1),
  isEnabled: z.boolean(),
  mode: z.enum(["shadow", "merge"]),
  projectIds: z.array(z.string()),
  intervalMinutes: z.number().int().min(1).max(1440),
  agentId: z.string().min(1).nullable(),
  maxParallelReviews: z.number().int().min(1).max(16),
});
const MAX_TASK_GROUP = 100;
const taskGroupSchema = z.object({ taskIds: z.array(z.string()).min(1).max(MAX_TASK_GROUP) });
const clearStorageSchema = z.object({ target: z.enum(["finished-tasks", "leftover-worktrees", "sweep-reports", "daemon-log"]) });
const confirmPullRequestSetupSchema = z.object({ url: z.string().min(1).max(500), items: z.array(z.string().min(1).max(2000)).min(1).max(50) });
const closeTaskDoneElsewhereSchema = z.object({ taskId: z.string(), commit: z.string().nullish(), pullRequest: z.string().nullish(), closedBy: z.enum(["app-user", "mcp-user"]) });
const taskChangesSchema = z.object({ taskId: z.string(), note: z.string() });

function parseParams<T>(method: DaemonMethodName, schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new InvalidParamsError(`Invalid params for ${method}: ${parsed.error.message}`);
  return parsed.data;
}

export function createRequestHandlers(orchestrator: RunOrchestrator, requestShutdown: () => void): TypedHandlers {
  return {
    async listSkills(params) {
      parseParams("listSkills", noParamsSchema, params);
      return orchestrator.listSkills();
    },
    async listAgents(params) {
      parseParams("listAgents", noParamsSchema, params);
      return orchestrator.listAgents();
    },
    async saveAgent(params) {
      return orchestrator.saveAgent(parseParams("saveAgent", saveAgentSchema, params).agent);
    },
    async deleteAgent(params) {
      await orchestrator.deleteAgent(parseParams("deleteAgent", agentIdSchema, params).agentId);
      return { deleted: true };
    },
    async listWorkflows(params) {
      parseParams("listWorkflows", noParamsSchema, params);
      return orchestrator.listWorkflows();
    },
    async saveWorkflow(params) {
      return orchestrator.saveWorkflow(parseParams("saveWorkflow", saveWorkflowSchema, params).workflow);
    },
    async deleteWorkflow(params) {
      await orchestrator.deleteWorkflow(parseParams("deleteWorkflow", workflowIdSchema, params).workflowId);
      return { deleted: true };
    },
    async saveWorkspaceSkills(params) {
      const { workspaceId, skills } = parseParams("saveWorkspaceSkills", saveWorkspaceSkillsSchema, params);
      return orchestrator.saveWorkspaceSkills(workspaceId, skills);
    },
    async getTeamFile(params) {
      parseParams("getTeamFile", noParamsSchema, params);
      return orchestrator.getTeamFile();
    },
    async setTeamFile(params) {
      return orchestrator.setTeamFile(parseParams("setTeamFile", setTeamFileSchema, params).path);
    },
    async listIssueSources(params) {
      parseParams("listIssueSources", noParamsSchema, params);
      return orchestrator.listIssueSources();
    },
    async saveIssueSource(params) {
      return orchestrator.saveIssueSource(parseParams("saveIssueSource", saveIssueSourceSchema, params).source);
    },
    async deleteIssueSource(params) {
      await orchestrator.deleteIssueSource(parseParams("deleteIssueSource", projectIdSchema, params).projectId);
      return { deleted: true };
    },
    async pollIssueSource(params) {
      return orchestrator.pollIssueSource(parseParams("pollIssueSource", projectIdSchema, params).projectId);
    },
    async listTasks(params) {
      parseParams("listTasks", noParamsSchema, params);
      return orchestrator.listTasks();
    },
    async checkTask(params) {
      return orchestrator.checkTask(parseParams("checkTask", checkTaskSchema, params));
    },
    async createTask(params) {
      return orchestrator.createTask(parseParams("createTask", createTaskSchema, params));
    },
    async updateTask(params) {
      const { taskId, draft } = parseParams("updateTask", updateTaskSchema, params);
      return orchestrator.updateTask(taskId, draft);
    },
    async stopTasks(params) {
      return orchestrator.stopTasks(parseParams("stopTasks", taskGroupSchema, params).taskIds);
    },
    async startTasks(params) {
      return orchestrator.startTasks(parseParams("startTasks", taskGroupSchema, params).taskIds);
    },
    async holdTasks(params) {
      return orchestrator.holdTasks(parseParams("holdTasks", taskGroupSchema, params).taskIds);
    },
    async resubmitTask(params) {
      return orchestrator.resubmitTask(parseParams("resubmitTask", taskIdSchema, params).taskId);
    },
    async approveTask(params) {
      return orchestrator.approveTask(parseParams("approveTask", taskIdSchema, params).taskId);
    },
    async saveWorkerSettings(params) {
      return orchestrator.saveWorkerSettings(parseParams("saveWorkerSettings", workerSettingsSchema, params));
    },
    async listWorkerActivity(params) {
      return orchestrator.listWorkerActivity(parseParams("listWorkerActivity", z.object({ id: z.string() }), params).id);
    },
    async listPullRequestReviews() {
      return orchestrator.listPullRequestReviews();
    },
    async confirmPullRequestSetup(params) {
      const { url, items } = parseParams("confirmPullRequestSetup", confirmPullRequestSetupSchema, params);
      return orchestrator.confirmPullRequestSetup(url, items);
    },
    async reviewPullRequestsNow(params) {
      return orchestrator.reviewPullRequestsNow(parseParams("reviewPullRequestsNow", z.object({ id: z.string().optional() }), params).id);
    },
    async runWorkerNow(params) {
      return orchestrator.runWorkerNow(parseParams("runWorkerNow", z.object({ id: z.string().min(1) }), params).id);
    },
    async archiveTasks(params) {
      return orchestrator.archiveTasks(parseParams("archiveTasks", taskGroupSchema, params).taskIds);
    },
    async unarchiveTasks(params) {
      return orchestrator.unarchiveTasks(parseParams("unarchiveTasks", taskGroupSchema, params).taskIds);
    },
    async passTask(params) {
      return orchestrator.passTask(parseParams("passTask", taskIdSchema, params).taskId);
    },
    async rejectTask(params) {
      return orchestrator.rejectTask(parseParams("rejectTask", taskIdSchema, params).taskId);
    },
    async answerTask(params) {
      const { taskId, note } = parseParams("answerTask", taskChangesSchema, params);
      return orchestrator.answerTask(taskId, note);
    },
    async reopenTask(params) {
      const { taskId, note } = parseParams("reopenTask", taskChangesSchema, params);
      return orchestrator.reopenTask(taskId, note);
    },
    async requestTaskChanges(params) {
      const { taskId, note } = parseParams("requestTaskChanges", taskChangesSchema, params);
      return orchestrator.requestTaskChanges(taskId, note);
    },
    async summarizeTaskOnOpen(params) {
      return orchestrator.summarizeTaskOnOpen(parseParams("summarizeTaskOnOpen", taskIdSchema, params).taskId);
    },
    async summarizeTaskCard(params) {
      const { taskId, note } = parseParams("summarizeTaskCard", summarizeTaskCardSchema, params);
      return orchestrator.summarizeTaskCard(taskId, note);
    },
    async getTaskDocuments(params) {
      return orchestrator.getTaskDocuments(parseParams("getTaskDocuments", taskIdSchema, params).taskId);
    },
    async listWorkspaces(params) {
      parseParams("listWorkspaces", noParamsSchema, params);
      return orchestrator.listWorkspaces();
    },
    async createWorkspace(params) {
      const { name, rootPath } = parseParams("createWorkspace", createWorkspaceSchema, params);
      return orchestrator.createWorkspace(name, rootPath);
    },
    async addWorkspaceRepo(params) {
      const { workspaceId, projectId, role, hint } = parseParams("addWorkspaceRepo", addWorkspaceRepoSchema, params);
      return orchestrator.addWorkspaceRepo(workspaceId, projectId, role, hint);
    },
    async getWorkspaceContext(params) {
      return orchestrator.getWorkspaceContext(parseParams("getWorkspaceContext", workspaceIdSchema, params).workspaceId);
    },
    async saveWorkspaceContext(params) {
      const { workspaceId, content } = parseParams("saveWorkspaceContext", saveWorkspaceContextSchema, params);
      return orchestrator.saveWorkspaceContext(workspaceId, content);
    },
    async shutdown(params) {
      parseParams("shutdown", noParamsSchema, params);
      requestShutdown();
      return { acknowledged: true };
    },
    async getDaemonInfo(params) {
      parseParams("getDaemonInfo", noParamsSchema, params);
      return orchestrator.describeDaemon();
    },
    async getUpdateReadiness(params) {
      parseParams("getUpdateReadiness", noParamsSchema, params);
      return orchestrator.getUpdateReadiness();
    },
    async holdNewWork(params) {
      return orchestrator.holdNewWork(parseParams("holdNewWork", z.object({ isHeld: z.boolean() }), params).isHeld);
    },
    async resumeAfterUsageLimit(params) {
      parseParams("resumeAfterUsageLimit", noParamsSchema, params);
      return orchestrator.resumeAfterUsageLimit();
    },
    async mergeRun(params) {
      return orchestrator.mergeRun(parseParams("mergeRun", runIdSchema, params).runId);
    },
    async getSweepReport(params) {
      parseParams("getSweepReport", noParamsSchema, params);
      return orchestrator.getSweepReport();
    },
    async setMaxConcurrentRuns(params) {
      return orchestrator.setMaxConcurrentRuns(parseParams("setMaxConcurrentRuns", z.object({ count: z.number().int().min(1).max(16) }), params).count);
    },
    async getStorageUsage(params) {
      parseParams("getStorageUsage", noParamsSchema, params);
      return orchestrator.getStorageUsage();
    },
    async closeTaskDoneElsewhere(params) {
      return orchestrator.closeTaskDoneElsewhere(parseParams("closeTaskDoneElsewhere", closeTaskDoneElsewhereSchema, params));
    },
    async deleteTask(params) {
      return orchestrator.deleteTask(parseParams("deleteTask", taskIdSchema, params).taskId);
    },
    async clearStorage(params) {
      return orchestrator.clearStorage(parseParams("clearStorage", clearStorageSchema, params).target);
    },
    async runSweep(params) {
      parseParams("runSweep", noParamsSchema, params);
      return orchestrator.runSweep();
    },
    async listProjects(params) {
      parseParams("listProjects", noParamsSchema, params);
      return orchestrator.listProjects();
    },
    async addProject(params) {
      return orchestrator.addProject(parseParams("addProject", addProjectSchema, params).repoPath);
    },
    async listRuns(params) {
      parseParams("listRuns", noParamsSchema, params);
      return orchestrator.listRuns();
    },
    async createRun(params) {
      const { projectId, prompt } = parseParams("createRun", createRunSchema, params);
      return orchestrator.createRun(projectId, prompt);
    },
    async stopRun(params) {
      return orchestrator.stopRun(parseParams("stopRun", runIdSchema, params).runId);
    },
    async getRunEvents(params) {
      return orchestrator.getRunEvents(parseParams("getRunEvents", runIdSchema, params).runId);
    },
    async getRunDiff(params) {
      return { diff: await orchestrator.getRunDiff(parseParams("getRunDiff", runIdSchema, params).runId) };
    },
    async deleteRunWorktree(params) {
      const { runId, isUnmergedBranchConfirmed } = parseParams("deleteRunWorktree", deleteWorktreeSchema, params);
      return orchestrator.deleteRunWorktree(runId, isUnmergedBranchConfirmed);
    },
  };
}
