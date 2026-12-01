import type { AgentProfile, Project, Run, Task, TaskStage, Workflow, Workspace } from "@agent-fleet/shared";
import { z } from "zod";
import type { CallDaemon } from "./daemon-caller.ts";

export class ToolInputError extends Error {
  override name = "ToolInputError";
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call(args: unknown, daemon: CallDaemon): Promise<unknown>;
}

const MAX_DOCUMENT_CHARACTERS = 20_000;
const MIN_TASK_ID_PREFIX = 4;
const DEFAULT_TASK_LIMIT = 20;
const MAX_TASK_LIMIT = 100;
const TASK_STAGES = ["planning", "awaiting-approval", "developing", "reviewing", "done", "failed", "rejected"] as const satisfies readonly TaskStage[];
const DEFAULT_GOAL_ROUNDS = 9;
const MAX_GOAL_ROUNDS = 30;
const APPROVAL_NOTE = "Approving, rejecting and requesting changes happen in the Agent Fleet app (Tasks tab); agents cannot do it through this server.";

function defineTool<Schema extends z.ZodType>(definition: {
  name: string;
  title: string;
  description: string;
  input: Schema;
  run: (args: z.infer<Schema>, daemon: CallDaemon) => Promise<unknown>;
}): McpTool {
  return {
    name: definition.name,
    title: definition.title,
    description: definition.description,
    inputSchema: z.toJSONSchema(definition.input),
    async call(args, daemon) {
      const parsed = definition.input.safeParse(args ?? {});
      if (!parsed.success) throw new ToolInputError(`Invalid arguments for ${definition.name}: ${z.prettifyError(parsed.error)}`);
      return definition.run(parsed.data, daemon);
    },
  };
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function findRepository(projects: readonly Project[], reference: string): Project {
  const wanted = reference.trim().toLowerCase();
  const matches = projects.filter((project) => project.name.toLowerCase() === wanted || normalizePath(project.repoPath) === normalizePath(reference.trim()));
  const known = projects.map((project) => project.name).join(", ") || "none";
  if (matches.length === 0) throw new ToolInputError(`No repository named or located at "${reference}". Known repositories: ${known}.`);
  const [match] = matches;
  if (matches.length > 1 || !match) throw new ToolInputError(`"${reference}" matches several repositories (${matches.map((project) => project.repoPath).join(", ")}); pass the full path instead.`);
  return match;
}

function findWorkflow(workflows: readonly Workflow[], reference: string | undefined): Workflow {
  const known = workflows.map((workflow) => `"${workflow.name}"`).join(", ") || "none";
  const workflow = reference
    ? workflows.find((candidate) => candidate.id === reference || candidate.name.toLowerCase() === reference.trim().toLowerCase())
    : workflows[0];
  if (!workflow) throw new ToolInputError(reference ? `No workflow "${reference}". Known workflows: ${known}.` : "Agent Fleet has no workflow yet; create one in the Team tab.");
  return workflow;
}

function findTask(tasks: readonly Task[], reference: string): Task {
  const wanted = reference.trim();
  if (wanted.length < MIN_TASK_ID_PREFIX) throw new ToolInputError(`Give at least ${MIN_TASK_ID_PREFIX} characters of the task id.`);
  const matches = tasks.filter((task) => task.id.startsWith(wanted));
  const [match] = matches;
  if (!match) throw new ToolInputError(`No task with id starting "${wanted}". Use list_tasks to see task ids.`);
  if (matches.length > 1) throw new ToolInputError(`Task id prefix "${wanted}" is ambiguous; give more characters.`);
  return match;
}

function describeWorkflow(workflow: Pick<Workflow, "steps">, agents: readonly AgentProfile[]) {
  return workflow.steps.map((step) => ({
    step: step.role,
    agent: agents.find((agent) => agent.id === step.agentId)?.name ?? "missing agent",
    waitsForApproval: step.waitForApproval,
  }));
}

function truncate(text: string): string {
  if (text.length <= MAX_DOCUMENT_CHARACTERS) return text;
  return `${text.slice(0, MAX_DOCUMENT_CHARACTERS)}\n… (truncated; ${text.length - MAX_DOCUMENT_CHARACTERS} more characters in the file)`;
}

function summarizeTask(task: Task, projects: readonly Project[]) {
  return {
    taskId: task.id,
    title: task.title,
    stage: task.stage,
    repository: projects.find((project) => project.id === task.homeProjectId)?.name ?? "unknown",
    workflow: task.workflowName,
    updatedAt: task.updatedAt,
  };
}

function describeNextStep(task: Task): string {
  const step = task.steps[task.stepIndex];
  if (task.stage === "awaiting-approval") return `Waiting for a person to approve the ${step?.role === "plan" ? "plan" : "review"} in the Agent Fleet app.`;
  if (task.stage === "done") return "Finished; the developers' work was gathered into a fleet/ branch of each repository.";
  if (task.stage === "failed") return `Stopped: ${task.failureReason ?? "unknown reason"}`;
  if (task.stage === "rejected") return "Rejected by a person.";
  return `Agents are working on the ${step?.role ?? task.stage} step.`;
}

function describeRun(run: Run, projects: readonly Project[], agents: readonly AgentProfile[]) {
  return {
    role: run.role,
    repository: projects.find((project) => project.id === run.projectId)?.name ?? "unknown",
    agent: agents.find((agent) => agent.id === run.agentId)?.name ?? null,
    status: run.status,
    gather: run.mergeState,
    gatheredInto: run.mergedInto,
    goal: run.goalRounds === null ? null : { outcome: run.goalOutcome ?? "in progress", checkRounds: run.goalFeedbackCount, lastCheck: run.goalFeedback },
    lastActivity: run.lastActivity,
    costUsd: run.totalCostUsd,
  };
}

function workspaceOf(workspaces: readonly Workspace[], projectId: string) {
  const workspace = workspaces.find((candidate) => candidate.repos.some((repo) => repo.projectId === projectId));
  const role = workspace?.repos.find((repo) => repo.projectId === projectId)?.role ?? null;
  return { workspace: workspace?.name ?? null, role };
}

export const TOOLS: readonly McpTool[] = [
  defineTool({
    name: "list_repositories",
    title: "List repositories",
    description: "List the repositories Agent Fleet manages, with the workspace each belongs to and its role there. Use the name (or path) as `repository` in create_task.",
    input: z.object({}),
    async run(_args, daemon) {
      const [projects, workspaces] = await Promise.all([daemon("listProjects", {}), daemon("listWorkspaces", {})]);
      return projects.map((project) => ({ name: project.name, path: project.repoPath, ...workspaceOf(workspaces, project.id) }));
    },
  }),
  defineTool({
    name: "list_workflows",
    title: "List workflows",
    description: "List the workflows a task can run through (for example Plan → Develop → Review) and which agent does each step. The first one is the default for create_task.",
    input: z.object({}),
    async run(_args, daemon) {
      const [workflows, agents] = await Promise.all([daemon("listWorkflows", {}), daemon("listAgents", {})]);
      return workflows.map((workflow, index) => ({ name: workflow.name, isDefault: index === 0, steps: describeWorkflow(workflow, agents) }));
    },
  }),
  defineTool({
    name: "list_agents",
    title: "List agents",
    description:
      "List the agent team: each agent's role (plan, dev, review), model, skills, the repositories a developer is bound to, and the shell commands it may run. Read this before writing a goal: a goal can only be checked with commands the repository's developer is allowed to run.",
    input: z.object({}),
    async run(_args, daemon) {
      const [agents, projects] = await Promise.all([daemon("listAgents", {}), daemon("listProjects", {})]);
      const repositoriesOf = (agent: AgentProfile) => {
        if (agent.role !== "dev") return [];
        if (agent.projectIds.length === 0) return "any repository without its own developer";
        return agent.projectIds.map((projectId) => projects.find((project) => project.id === projectId)?.name ?? "unknown");
      };
      return agents.map((agent) => ({
        name: agent.name,
        role: agent.role,
        model: agent.model ?? "daemon default",
        skills: agent.skills,
        repositories: repositoriesOf(agent),
        allowedCommands: agent.commandAllowlist,
      }));
    },
  }),
  defineTool({
    name: "create_task",
    title: "Create an Agent Fleet task",
    description: [
      "Hand a task to the Agent Fleet agent team. Agents plan it, develop it in isolated git worktrees (one per repository, in dependency order), review it, and gather the work into a fleet/ branch.",
      "Write the description as a task prompt: the goal (the end state and why) and how to verify it is achieved (commands that pass/fail, numbers to beat). A GitHub issue written by gf-write-issues can be pasted as is.",
      "Pass `goal` to make the implement step a goal loop: the developer keeps working until a separate checker sees the condition met (or `goal_rounds` checks fail). With `goal` and no `workflow`, the task skips planning and runs only the goal loop (plus a review if `review` is true). Write the goal as checkable evidence, e.g. '`pnpm test -- search` passes and `pnpm lint` reports no errors'; the developer agent must be allowed to run those commands (agent setting: allowed commands).",
      APPROVAL_NOTE,
    ].join(" "),
    input: z.object({
      repository: z.string().min(1).describe("Main repository: its name from list_repositories, or its path. Other repositories in the same workspace can be changed too."),
      title: z.string().min(1).max(200).describe("Short outcome-first title."),
      description: z.string().max(20_000).describe("The task prompt: goal plus how achievement is verified."),
      workflow: z.string().optional().describe("Workflow name from list_workflows. Defaults to the first workflow, unless `goal` is given without a workflow (then: goal loop only)."),
      goal: z.string().max(4000).optional().describe("Condition the implement step loops on until a checker sees it met, written as checkable evidence."),
      goal_rounds: z.number().int().min(1).max(MAX_GOAL_ROUNDS).optional().describe(`How many failed checks before the loop gives up and the task stops for a person (default ${DEFAULT_GOAL_ROUNDS}).`),
      review: z.boolean().optional().describe("For a goal-only task: also run a review before gathering."),
    }),
    async run(args, daemon) {
      const [projects, workflows] = await Promise.all([daemon("listProjects", {}), daemon("listWorkflows", {})]);
      const repository = findRepository(projects, args.repository);
      const goal = args.goal?.trim() ? { condition: args.goal.trim(), rounds: args.goal_rounds ?? DEFAULT_GOAL_ROUNDS } : null;
      const isGoalOnly = goal !== null && args.workflow === undefined;
      const workflowId = isGoalOnly ? null : findWorkflow(workflows, args.workflow).id;
      const task = await daemon("createTask", { homeProjectId: repository.id, workflowId, title: args.title, description: args.description, goal, review: args.review ?? false });
      return { ...summarizeTask(task, projects), next: describeNextStep(task), note: APPROVAL_NOTE };
    },
  }),
  defineTool({
    name: "list_tasks",
    title: "List Agent Fleet tasks",
    description: "List Agent Fleet tasks, newest first, optionally only those in one stage.",
    input: z.object({
      stage: z.enum(TASK_STAGES).optional().describe("Only tasks in this stage."),
      limit: z.number().int().min(1).max(MAX_TASK_LIMIT).optional().describe(`How many tasks to return (default ${DEFAULT_TASK_LIMIT}).`),
    }),
    async run(args, daemon) {
      const [tasks, projects] = await Promise.all([daemon("listTasks", {}), daemon("listProjects", {})]);
      return tasks
        .filter((task) => !args.stage || task.stage === args.stage)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .slice(0, args.limit ?? DEFAULT_TASK_LIMIT)
        .map((task) => summarizeTask(task, projects));
    },
  }),
  defineTool({
    name: "get_task",
    title: "Get an Agent Fleet task",
    description: "Show one task in detail: stage, what happens next, the order repositories change in, every agent run, the review verdict, and the plan and review documents.",
    input: z.object({ task_id: z.string().min(1).describe(`Task id, or a unique prefix of at least ${MIN_TASK_ID_PREFIX} characters.`) }),
    async run(args, daemon) {
      const [tasks, projects, runs, agents] = await Promise.all([daemon("listTasks", {}), daemon("listProjects", {}), daemon("listRuns", {}), daemon("listAgents", {})]);
      const task = findTask(tasks, args.task_id);
      const documents = await daemon("getTaskDocuments", { taskId: task.id });
      const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? "unknown";
      return {
        ...summarizeTask(task, projects),
        description: task.description,
        goal: task.goal,
        githubIssue: task.source?.url ?? null,
        next: describeNextStep(task),
        steps: describeWorkflow(task, agents),
        currentStep: task.steps[task.stepIndex]?.role ?? null,
        repositoryOrder: task.repoOrder.map((group) => group.map(projectName)),
        reviewVerdict: task.reviewVerdict,
        failureReason: task.failureReason,
        runs: runs
          .filter((run) => run.taskId === task.id)
          .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
          .map((run) => describeRun(run, projects, agents)),
        plan: documents.plan ? { path: documents.plan.path, content: truncate(documents.plan.content) } : null,
        review: documents.review ? { path: documents.review.path, content: truncate(documents.review.content) } : null,
      };
    },
  }),
];
