import type { DaemonMethodName, DaemonMethods } from "@agent-fleet/shared";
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
const createTaskSchema = z.object({ homeProjectId: z.string(), title: z.string(), description: z.string() });
const taskIdSchema = z.object({ taskId: z.string() });
const taskChangesSchema = z.object({ taskId: z.string(), note: z.string() });

function parseParams<T>(method: DaemonMethodName, schema: z.ZodType<T>, params: unknown): T {
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new InvalidParamsError(`Invalid params for ${method}: ${parsed.error.message}`);
  return parsed.data;
}

export function createRequestHandlers(orchestrator: RunOrchestrator, requestShutdown: () => void): TypedHandlers {
  return {
    async listTasks(params) {
      parseParams("listTasks", noParamsSchema, params);
      return orchestrator.listTasks();
    },
    async createTask(params) {
      const { homeProjectId, title, description } = parseParams("createTask", createTaskSchema, params);
      return orchestrator.createTask(homeProjectId, title, description);
    },
    async approveTask(params) {
      return orchestrator.approveTask(parseParams("approveTask", taskIdSchema, params).taskId);
    },
    async rejectTask(params) {
      return orchestrator.rejectTask(parseParams("rejectTask", taskIdSchema, params).taskId);
    },
    async requestTaskChanges(params) {
      const { taskId, note } = parseParams("requestTaskChanges", taskChangesSchema, params);
      return orchestrator.requestTaskChanges(taskId, note);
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
    async mergeRun(params) {
      return orchestrator.mergeRun(parseParams("mergeRun", runIdSchema, params).runId);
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
