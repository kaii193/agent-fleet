import type { AgentProfile, Project, Run, Task, TaskMode, TaskStage, Workflow, Workspace } from "@agent-fleet/shared";
import { describeClosure, isDoneElsewhere, mustEditBeforeResume, rejectionTextOf } from "@agent-fleet/shared";
import { z } from "zod";
import type { CallDaemon } from "./daemon-caller.ts";
import { readTaskWritingGuide, skillsDirectory } from "./writing-guide.ts";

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
const TASK_STAGES = ["on-hold", "backlog", "checking", "needs-input", "planning", "awaiting-approval", "developing", "reviewing", "done", "failed", "rejected", "not-needed"] as const satisfies readonly TaskStage[];
const PRIORITIES = ["P0", "P1", "P2", "P3"] as const;
const RISKS = ["low", "medium", "high"] as const;
const DEFAULT_GOAL_ROUNDS = 8;
const MAX_GOAL_ROUNDS = 30;
const TASK_GROUPING_NOTE =
  "Put related work in one repository into one task, or into one parent task with sub-tasks when the diff would be too large to review; never make small tasks that only wait for each other. A task with `depends_on` starts as soon as the earlier task is finished, on top of its open pull request, and its own pull request merges after that one; when the two are in different repositories or go into different target branches, or it depends on two separate branches, it waits for the merge by itself.";
const DEPENDS_ON_DESCRIPTION = "Task ids (or unique prefixes) that must be finished first. In the same repository their pull requests may still be open: this task starts from that branch.";
const WAIT_FOR_MERGE_DESCRIPTION = "true only when the task truly needs the merged version of the tasks in `depends_on`, for example something released or deployed from the target branch. Default false: it starts once they are finished, even while their pull requests are open.";
const APPROVAL_NOTE = "A new task is checked by the supervisor at once and, when ready, waits in Queued to run in priority order; with hold it waits On hold until it is started. start_tasks starts held tasks or resumes stopped ones when the user asks; approving, rejecting and requesting changes happen only in the app.";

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

function describeRescueGiveUp({ rescueGaveUp }: Task) {
  if (!rescueGaveUp) return null;
  const { rootCause, why, needed, rescues, at } = rescueGaveUp;
  return { rootCause, why, needed, rescues, at };
}

function summarizeTask(task: Task, projects: readonly Project[]) {
  return {
    taskId: task.id,
    title: task.title,
    stage: task.stage,
    repository: projects.find((project) => project.id === task.homeProjectId)?.name ?? "unknown",
    workflow: task.workflowName || (task.mode.kind === "auto" ? "chosen by risk when it starts" : task.mode.kind),
    priority: task.priority,
    risk: task.risk ?? "decided by the supervisor",
    ...(task.integrationBranch ? { integrationBranch: task.integrationBranch, subTasks: task.dependsOn.length } : {}),
    ...(task.parentId ? { parentTaskId: task.parentId } : {}),
    rescueGaveUp: describeRescueGiveUp(task),
    updatedAt: task.updatedAt,
  };
}

function resolveDependencies(tasks: readonly Task[], references: readonly string[] | undefined): string[] {
  return (references ?? []).map((reference) => findTask(tasks, reference).id);
}

function resolveMode(workflows: readonly Workflow[], args: { workflow?: string | undefined; goal_only?: boolean | undefined; review?: boolean | undefined }): TaskMode {
  if (args.goal_only) return { kind: "goal-only", review: args.review ?? false };
  if (args.workflow) return { kind: "workflow", workflowId: findWorkflow(workflows, args.workflow).id };
  return { kind: "auto" };
}

function describeNoLongerNeeded(task: Task): string {
  const closing = task.closure ? describeClosure(task.closure) : "No longer needed.";
  return isDoneElsewhere(task) ? `${closing} Tasks that depend on it go on.` : `${closing} Tasks that depend on it stay blocked until their dependencies are changed with update_task.`;
}

function describeDependencyWait({ dependencyWait }: Task): string {
  if (!dependencyWait) return "";
  const { finish, merge, reason } = dependencyWait;
  const finishing = finish.length > 0 ? [`${finish.length} earlier task(s) finish`] : [];
  const merging = merge.length > 0 ? [`${merge.length} earlier task(s) are merged${reason ? ` (${reason})` : ""}`] : [];
  return [...finishing, ...merging, ""].join(" and ");
}

function describeNextStep(task: Task): string {
  const step = task.steps[task.stepIndex];
  if (mustEditBeforeResume(task)) return `${rejectionTextOf(task) ?? ""} Starting it again without a change is refused again: fix the task with update_task (it is checked again by itself), do not call start_tasks.`;
  if (task.stage === "on-hold" && task.readinessNote && !task.isChecked) return `Blocked and put back On hold: ${task.readinessNote}. Fix the task with update_task (it is checked again), then start it with start_tasks when the user asks.`;
  if (task.stage === "on-hold") return task.isChecked ? "On hold, checked and Ready: start_tasks runs it when the user asks." : "On hold: nothing runs until it is started (start_tasks when the user asks, or the app).";
  if (task.stage === "backlog" && !task.isChecked) return "Queued; the supervisor checks it before it runs.";
  if (task.stage === "backlog") return `Checked and ready; it runs when ${describeDependencyWait(task)}a slot is free.`;
  if (task.stage === "checking") return "The supervisor is checking whether the task is ready (goal and a runnable proof).";
  if (task.stage === "needs-input") return `Not ready: ${task.readinessNote ?? "see the task"}. Fix it with update_task; it goes back to the backlog.`;
  if (task.stage === "awaiting-approval") return `Waiting for a person to approve the ${step?.role === "plan" ? "plan" : "review"} in the Agent Fleet app.`;
  if (task.stage === "done") return "Finished; the developers' work was gathered into a fleet/ branch of each repository.";
  if (task.rescueGaveUp) return `The Task Rescue Worker gave up on it and nothing runs until its owner decides. Root cause: ${task.rescueGaveUp.rootCause} To decide: ${task.rescueGaveUp.needed} When the user asks: answer_task gives the answer and resumes it, update_task changes the task (the worker then looks at it again), start_tasks resumes it as it is.`;
  if (task.stage === "failed") return `Stopped: ${task.failureSummary ?? task.failureReason ?? "unknown reason"}. When the user asks, start_tasks resumes it from the step that stopped.`;
  if (task.stage === "rejected") return "Rejected by a person.";
  if (task.stage === "not-needed") return describeNoLongerNeeded(task);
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
    name: "get_task_writing_guide",
    title: "How to write Agent Fleet tasks",
    description:
      "Return the team's guide for turning a request and its architecture into Agent Fleet tasks: how to pin the goal and the check that proves it (af-write-requirement), then how to shape, draft, confirm and create the tasks (af-fleet-task). Pass `repository`: when that repository has its own `.claude/skills/af-fleet-task/SKILL.md`, its rules for acceptance criteria and proof replace the general ones, and the guide also returns the context of the repository's workspace (how its repositories fit together and how the product runs), which decides what proof each criterion can have. Call it before writing or creating any task, and follow it.",
    input: z.object({
      repository: z.string().min(1).optional().describe("The main repository of the tasks you will write: its name from list_repositories, or its path."),
    }),
    async run(args, daemon) {
      const project = args.repository ? findRepository(await daemon("listProjects", {}), args.repository) : null;
      const repoPath = project?.repoPath ?? null;
      const sections = await readTaskWritingGuide(skillsDirectory(process.env), repoPath);
      const missing = sections.filter((section) => section.content === null);
      if (missing.length > 0) {
        throw new ToolInputError(`The task-writing guide is not installed: ${missing.map((section) => section.path).join(", ")} not found. Copy the skills in the agent-fleet repository's skills/ folder into ~/.claude/skills (the af-setup skill does it), then call this again.`);
      }
      const workspace = project ? (await daemon("listWorkspaces", {})).find((candidate) => candidate.repos.some((repo) => repo.projectId === project.id)) : undefined;
      const context = workspace ? await daemon("getWorkspaceContext", { workspaceId: workspace.id }) : null;
      return {
        howToUse: [
          "Follow both parts in order: first pin the goal and its check with the user, then draft the tasks and create them only after the user agrees.",
          context?.content
            ? "Read workspaceContext first. Its 'How the product runs' section says how each repository starts, which services and test accounts exist and what agents cannot reach: give every criterion a proof the agents can produce there, and move the rest to manual checks."
            : project
              ? "This repository's workspace has no context file yet, so nothing says how the product runs. Ask the user how each criterion can be proven, and suggest running the af-setup skill."
              : "Pass `repository` to also get its workspace context, which says what proof each criterion can have.",
        ].join(" "),
        guides: sections.map((section) => ({ skill: section.skill, source: section.path, content: section.content })),
        ...(workspace && context?.content ? { workspaceContext: { workspace: workspace.name, source: context.path, content: context.content } } : {}),
      };
    },
  }),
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
    name: "check_task",
    title: "Check a task before handing it over",
    description: [
      "Run the intake a task would get, on a draft, before creating it, while the user is still in this conversation: after create_task nobody can fix the task itself.",
      "Before calling it, review the draft yourself as the supervisor would (see get_task_writing_guide): every 'Done when' line has '— Proof: <a request, a screen or a script, and what it must show>' or ends with '(kiểm tay)'; nothing in the request is left without a line; no line contradicts another or an acceptance command; nothing it assumes about the code is false; no open decision changes what the user gets. Ask the user about each problem.",
      "Pass `proofs`: for each 'Done when' line, in order, one command run from the repository root that checks it and exits non-zero while the feature is missing, or null for a '(kiểm tay)' line.",
      "Agent Fleet checks the handover conditions and the services, and runs the acceptance commands and every proof command on the target branch, where each proof must fail. It takes up to a few minutes. Fix every gap with the user and check again until `ready` is true, then pass the returned `checked` to create_task, so the task skips the supervisor and starts at once.",
    ].join(" "),
    input: z.object({
      repository: z.string().min(1).describe("Main repository: its name from list_repositories, or its path."),
      title: z.string().min(1).max(200),
      description: z.string().max(20_000).describe("The task prompt, with its 'Done when' list; each line ends with '— Proof: …' or '(kiểm tay)'."),
      goal: z.string().max(4000).optional(),
      acceptance: z.array(z.string().min(1).max(500)).max(10).optional(),
      proofs: z.array(z.string().max(500).nullable()).max(50).describe("One entry per 'Done when' line, in order: the command that proves it, or null for '(kiểm tay)'."),
      commit_title: z.string().max(200).optional().describe("The commit and pull request title in the repository's format, e.g. feat(cart): show prices with VAT."),
      priority: z.enum(PRIORITIES).optional(),
      risk: z.enum(RISKS).optional(),
      target_branch: z.string().optional(),
    }),
    async run(args, daemon) {
      const [projects, workflows] = await Promise.all([daemon("listProjects", {}), daemon("listWorkflows", {})]);
      const repository = findRepository(projects, args.repository);
      const result = await daemon("checkTask", {
        homeProjectId: repository.id,
        title: args.title,
        description: args.description,
        goal: args.goal?.trim() ? { condition: args.goal.trim(), rounds: DEFAULT_GOAL_ROUNDS } : null,
        acceptance: args.acceptance ?? [],
        mode: resolveMode(workflows, {}),
        priority: args.priority ?? "P2",
        risk: args.risk ?? null,
        dependsOn: [],
        targetBranch: args.target_branch?.trim() || null,
        parentId: null,
        integrationBranch: null,
        proofs: args.proofs,
      });
      return {
        ...result,
        checked: result.ready ? { commit_title: args.commit_title ?? null, proofs: args.proofs, checked_at: result.checkedAt } : null,
        next: result.ready ? "Ready: call create_task with the same fields and this `checked`." : "Not ready: fix each gap with the user, then call check_task again.",
      };
    },
  }),
  defineTool({
    name: "create_task",
    title: "Add a task to Agent Fleet",
    description: [
      "Before writing the first task in a conversation, call get_task_writing_guide and follow it.",
      "Add a task to Agent Fleet. The supervisor judges its risk at once and it waits in Queued, running by priority (P0 first). It is never sent back for input: a planner clarifies it and decides what is open, writes the acceptance criteria in plain words with how each is shown (a screenshot, a curl call or a script), the developer works until each is proven, and QC tests every criterion itself before the pull request opens. Set `hold` when the user says not to do it yet (for example a later sprint): it then waits On hold, unchecked, until a person drags it to Queued in the app.",
      TASK_GROUPING_NOTE,
      "Write the description as a task prompt: the end state, real constraints, and a 'Done when' list of what a user or caller sees. `goal` is optional: the planner turns the 'Done when' list into the criteria the developer loops on.",
      "Leave `workflow` empty to let the risk choose it; set `goal_only` for small tasks that need no plan.",
      APPROVAL_NOTE,
    ].join(" "),
    input: z.object({
      repository: z.string().min(1).describe("Main repository: its name from list_repositories, or its path. Other repositories in the same workspace can be changed too."),
      title: z.string().min(1).max(200).describe("Short outcome-first title."),
      description: z.string().max(20_000).describe("The task prompt: end state, constraints, 'Done when' list."),
      goal: z.string().max(4000).optional().describe("Optional hint on how to prove it; the planner folds it into the acceptance criteria."),
      acceptance: z.array(z.string().min(1).max(500)).max(10).optional().describe("Optional commands that are part of the task's proof. An independent verifier, an agent that knows nothing of the developer's run, runs them itself in the worktree with the repository's real .env; any failure sends the work back to the developer. Each must exit non-zero when the result is missing and finish within 15 minutes. A goal that measures its result with a script under eval/ or scripts/ needs that script here. The repository's gates (lint, the whole test suite) run anyway; do not repeat them here."),
      goal_rounds: z.number().int().min(1).max(MAX_GOAL_ROUNDS).optional().describe(`Failed checks before the loop gives up (default ${DEFAULT_GOAL_ROUNDS}).`),
      priority: z.enum(PRIORITIES).optional().describe("P0 (urgent) … P3 (low); default P2."),
      risk: z.enum(RISKS).optional().describe("Leave empty for the supervisor to judge. high = auth, payments, migrations, contract changes, CI."),
      depends_on: z.array(z.string()).optional().describe(DEPENDS_ON_DESCRIPTION),
      wait_for_merge: z.boolean().optional().describe(WAIT_FOR_MERGE_DESCRIPTION),
      workflow: z.string().optional().describe("Force a workflow by name; empty = chosen by risk."),
      goal_only: z.boolean().optional().describe("Skip planning: only the goal loop (needs `goal`)."),
      review: z.boolean().optional().describe("With goal_only: also review before gathering."),
      target_branch: z.string().optional().describe("Branch the pull request targets, when the repository allows more than one (e.g. main or dev for mvp); empty = the repository's default."),
      hold: z.boolean().optional().describe("true only when the user says not to start it yet; it then waits On hold until a person drags it to Queued in the app."),
      integration_branch: z.string().optional().describe("Makes this the parent task of a multi-part feature, e.g. feat/findy-memory. Its sub-tasks merge into this branch on GitHub; once all are done it runs the checks and a deep review on the whole branch and opens ONE pull request into the target branch. Create the parent first, then its sub-tasks with `parent`."),
      parent: z.string().optional().describe("Parent task id (or unique prefix) with an integration branch. The sub-task never opens its own pull request: when its review is clear it merges into the parent's branch, and tasks depending on it start right away."),
      checked: z
        .object({ commit_title: z.string().max(200).nullable(), proofs: z.array(z.string().max(500).nullable()).max(50), checked_at: z.string() })
        .optional()
        .describe("The `checked` check_task returned when it was ready, for the same description: the task then skips the supervisor's check. Leave it out if the description changed since."),
    }),
    async run(args, daemon) {
      const [projects, workflows, tasks] = await Promise.all([daemon("listProjects", {}), daemon("listWorkflows", {}), daemon("listTasks", {})]);
      const repository = findRepository(projects, args.repository);
      const goal = args.goal?.trim() ? { condition: args.goal.trim(), rounds: args.goal_rounds ?? DEFAULT_GOAL_ROUNDS } : null;
      const task = await daemon("createTask", {
        homeProjectId: repository.id,
        title: args.title,
        description: args.description,
        goal,
        acceptance: args.acceptance ?? [],
        mode: resolveMode(workflows, args),
        priority: args.priority ?? "P2",
        risk: args.risk ?? null,
        dependsOn: resolveDependencies(tasks, args.depends_on),
        waitForMerge: args.wait_for_merge ?? false,
        targetBranch: args.target_branch?.trim() || null,
        parentId: args.parent?.trim() ? findTask(tasks, args.parent).id : null,
        integrationBranch: args.integration_branch?.trim() || null,
        hold: args.hold ?? false,
        checked: args.checked ? { commitTitle: args.checked.commit_title, proofs: args.checked.proofs, checkedAt: args.checked.checked_at } : null,
      });
      return { ...summarizeTask(task, projects), next: describeNextStep(task), note: APPROVAL_NOTE };
    },
  }),
  defineTool({
    name: "update_task",
    title: "Fix a task that has not run or has stopped",
    description:
      "Change a task that is On hold, in the backlog, sent back as 'needs input' by the supervisor, or Stopped. Only the fields you pass change. A 'needs input' task goes back to the backlog to be checked again. A Stopped task keeps its finished steps; fix its goal or description here, then resume it with start_tasks. Set `wait_for_merge` only when the task truly needs the merged version of the tasks it depends on; otherwise it starts once they are finished, on top of their open pull request.",
    input: z.object({
      task_id: z.string().min(1).describe("Task id or unique prefix."),
      title: z.string().min(1).max(200).optional(),
      description: z.string().max(20_000).optional(),
      goal: z.string().max(4000).optional().describe("New goal; an empty string removes it."),
      acceptance: z.array(z.string().min(1).max(500)).max(10).optional().describe("Replaces the acceptance commands; an empty list removes them. Optional commands that are part of the task's proof. An independent verifier, an agent that knows nothing of the developer's run, runs them itself in the worktree with the repository's real .env; any failure sends the work back to the developer. Each must exit non-zero when the result is missing and finish within 15 minutes. A goal that measures its result with a script under eval/ or scripts/ needs that script here. The repository's gates (lint, the whole test suite) run anyway; do not repeat them here."),
      goal_rounds: z.number().int().min(1).max(MAX_GOAL_ROUNDS).optional(),
      priority: z.enum(PRIORITIES).optional(),
      risk: z.enum([...RISKS, "auto"]).optional().describe("auto = let the supervisor judge."),
      depends_on: z.array(z.string()).optional().describe(`Replaces the earlier tasks. ${DEPENDS_ON_DESCRIPTION}`),
      wait_for_merge: z.boolean().optional().describe(WAIT_FOR_MERGE_DESCRIPTION),
      workflow: z.string().optional(),
      goal_only: z.boolean().optional(),
      review: z.boolean().optional(),
      target_branch: z.string().optional().describe("New target branch; an empty string means the repository's default."),
      parent: z.string().optional().describe("Move the task under this parent task (id or prefix); an empty string makes it a standalone task again."),
    }),
    async run(args, daemon) {
      const [projects, workflows, tasks] = await Promise.all([daemon("listProjects", {}), daemon("listWorkflows", {}), daemon("listTasks", {})]);
      const task = findTask(tasks, args.task_id);
      const goalText = args.goal === undefined ? task.goal?.condition : args.goal.trim();
      const goal = goalText ? { condition: goalText, rounds: args.goal_rounds ?? task.goal?.rounds ?? DEFAULT_GOAL_ROUNDS } : null;
      const isModeChanged = args.workflow !== undefined || args.goal_only !== undefined || args.review !== undefined;
      const updated = await daemon("updateTask", {
        taskId: task.id,
        draft: {
          title: args.title ?? task.title,
          description: args.description ?? task.description,
          goal,
          acceptance: args.acceptance ?? task.acceptance,
          mode: isModeChanged ? resolveMode(workflows, args) : task.mode,
          priority: args.priority ?? task.priority,
          risk: args.risk === undefined ? task.risk : args.risk === "auto" ? null : args.risk,
          dependsOn: args.depends_on === undefined ? task.dependsOn : resolveDependencies(tasks, args.depends_on),
          waitForMerge: args.wait_for_merge ?? task.waitForMerge,
          targetBranch: args.target_branch === undefined ? task.targetBranch : args.target_branch.trim() || null,
          parentId: args.parent === undefined ? task.parentId : args.parent.trim() ? findTask(tasks, args.parent).id : null,
          integrationBranch: task.integrationBranch,
        },
      });
      const final = updated.stage === "needs-input" ? await daemon("resubmitTask", { taskId: updated.id }) : updated;
      return { ...summarizeTask(final, projects), next: describeNextStep(final) };
    },
  }),
  defineTool({
    name: "list_tasks",
    title: "List Agent Fleet tasks",
    description: "List Agent Fleet tasks, newest first, optionally only those in one stage. `rescueGaveUp` is set on a stopped task the Task Rescue Worker will not touch again: its root cause and what its owner must decide; null on every other task.",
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
    description: "Show one task in detail: stage, what happens next, the order repositories change in, every agent run, the review verdict, and the plan and review documents. For a task the Task Rescue Worker gave up on, `rescueGaveUp` holds the root cause, why it gave up and what to decide; `rescueAttempts` lists each rescue.",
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
        dependsOn: task.dependsOn.map((dependencyId) => tasks.find((candidate) => candidate.id === dependencyId)?.title ?? dependencyId),
        waitForMerge: task.waitForMerge,
        waitsFor: task.dependencyWait,
        buildsOnPullRequest: task.stack?.prUrl ?? null,
        readinessNote: task.readinessNote,
        next: describeNextStep(task),
        rescueAttempts: task.rescueAttempts ?? [],
        steps: describeWorkflow(task, agents),
        currentStep: task.steps[task.stepIndex]?.role ?? null,
        repositoryOrder: task.repoOrder.map((group) => group.map(projectName)),
        reviewVerdict: task.reviewVerdict,
        closure: task.closure ?? null,
        failureSummary: task.failureSummary,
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
  defineTool({
    name: "start_tasks",
    title: "Start or resume Agent Fleet tasks",
    description:
      "Start tasks that wait On hold, or resume Stopped tasks from the step that stopped (earlier steps are kept). Use it only when the user asks to start, run or resume tasks. Tasks that depend on each other must be started together: the daemon refuses a group that leaves out an On hold task one of them depends on, and its message names the missing tasks.",
    input: z.object({
      task_ids: z.array(z.string().min(1)).min(1).max(100).describe(`Task ids, or unique prefixes of at least ${MIN_TASK_ID_PREFIX} characters.`),
    }),
    async run(args, daemon) {
      const [tasks, projects] = await Promise.all([daemon("listTasks", {}), daemon("listProjects", {})]);
      const taskIds = args.task_ids.map((reference) => findTask(tasks, reference).id);
      const started = await daemon("startTasks", { taskIds });
      return started.map((task) => ({ ...summarizeTask(task, projects), next: describeNextStep(task) }));
    },
  }),
  defineTool({
    name: "answer_task",
    title: "Answer a Stopped Agent Fleet task and resume it",
    description:
      "Record the user's decision on a Stopped task (for example which option to take when it says it needs a person) and resume it from the step that stopped. The decision is given to the developer, the goal checker and the reviewer, wins over the parts of the task it contradicts, and is listed in the pull request. Use it only with the user's own decision.",
    input: z.object({
      task_id: z.string().min(1).describe(`Task id, or a unique prefix of at least ${MIN_TASK_ID_PREFIX} characters.`),
      decision: z.string().min(1).max(600).describe("The decision, in plain words: what to do and which part of the task it overrides."),
    }),
    async run(args, daemon) {
      const [tasks, projects] = await Promise.all([daemon("listTasks", {}), daemon("listProjects", {})]);
      const task = await daemon("answerTask", { taskId: findTask(tasks, args.task_id).id, note: args.decision });
      return { ...summarizeTask(task, projects), next: describeNextStep(task) };
    },
  }),
  defineTool({
    name: "stop_tasks",
    title: "Stop Agent Fleet tasks",
    description:
      "Stop tasks now. Every agent the task has running or queued is stopped and the task goes to Stopped; start_tasks resumes it later from the step that stopped. A task waiting in Queued is put On hold instead. Tasks with no agent running (Done, On hold, waiting for approval) are refused with the reason. Use it only when the user asks to stop, cancel or pause tasks.",
    input: z.object({
      task_ids: z.array(z.string().min(1)).min(1).max(100).describe(`Task ids, or unique prefixes of at least ${MIN_TASK_ID_PREFIX} characters.`),
    }),
    async run(args, daemon) {
      const [tasks, projects] = await Promise.all([daemon("listTasks", {}), daemon("listProjects", {})]);
      const stopped = [];
      const refused = [];
      for (const reference of args.task_ids) {
        const task = findTask(tasks, reference);
        try {
          const [after] = await daemon("stopTasks", { taskIds: [task.id] });
          if (after) stopped.push({ ...summarizeTask(after, projects), next: describeNextStep(after) });
        } catch (error) {
          refused.push({ title: task.title, reason: error instanceof Error ? error.message : String(error) });
        }
      }
      return { stopped, refused };
    },
  }),
  defineTool({
    name: "mark_done_elsewhere",
    title: "Mark an Agent Fleet task as done elsewhere",
    description:
      "Close a task whose work was already done outside it, and record where: exactly one of `commit` (on the branch the task's work goes into) or `pull_request` (merged). The task moves to No longer needed and the tasks that depend on it go on. It works on a task that is On hold, Queued, waiting for a person, Stopped or Rejected, with no agent running and no unfinished sub-task. Use it only when the user says the work is done elsewhere; it cannot be undone, but calling it again with another reference corrects where the work was done.",
    input: z.object({
      task_id: z.string().min(1).describe(`Task id, or a unique prefix of at least ${MIN_TASK_ID_PREFIX} characters.`),
      commit: z.string().optional().describe("The commit that did the work: 7 to 40 characters of its hash."),
      pull_request: z.string().optional().describe("Full link of the merged pull request that did the work, in this or another repository."),
    }),
    async run(args, daemon) {
      const [tasks, projects] = await Promise.all([daemon("listTasks", {}), daemon("listProjects", {})]);
      const task = await daemon("closeTaskDoneElsewhere", { taskId: findTask(tasks, args.task_id).id, commit: args.commit ?? null, pullRequest: args.pull_request ?? null, closedBy: "mcp-user" });
      return { ...summarizeTask(task, projects), closure: task.closure ?? null, next: describeNextStep(task) };
    },
  }),
  defineTool({
    name: "delete_tasks",
    title: "Delete Agent Fleet tasks",
    description:
      "Delete tasks with their run logs, plans, reviews, proofs and leftover worktrees. Pull requests and issues on GitHub are not touched. Use it only when the user asks to delete specific tasks (for example duplicates or finished ones), and name what you delete. Running tasks, and tasks that unfinished tasks still depend on, are refused; dependents in the same call are deleted first.",
    input: z.object({
      task_ids: z.array(z.string().min(1)).min(1).max(100).describe(`Task ids, or unique prefixes of at least ${MIN_TASK_ID_PREFIX} characters.`),
    }),
    async run(args, daemon) {
      const tasks = await daemon("listTasks", {});
      let remaining = args.task_ids.map((reference) => findTask(tasks, reference));
      const deleted: string[] = [];
      let refused = new Map<string, string>();
      const maxPasses = remaining.length;
      for (let pass = 0; pass < maxPasses && remaining.length > 0; pass++) {
        refused = new Map();
        for (const task of remaining) {
          try {
            await daemon("deleteTask", { taskId: task.id });
            deleted.push(task.title);
          } catch (error) {
            refused.set(task.id, error instanceof Error ? error.message : String(error));
          }
        }
        const isStuck = refused.size === remaining.length;
        remaining = remaining.filter((task) => refused.has(task.id));
        if (isStuck) break;
      }
      return { deleted, kept: remaining.map((task) => ({ title: task.title, reason: refused.get(task.id) ?? "" })) };
    },
  }),
  defineTool({
    name: "get_sweep_report",
    title: "Get the latest Agent Fleet sweep",
    description:
      "Show the latest sweep, which the daemon runs every few minutes (the schedule field says how often): runs it stopped for being stuck, tasks it retried, tasks blocked by a failed dependency, tasks waiting for a person, and pull requests that are old or have failing checks. Read this first when reporting fleet status.",
    input: z.object({}),
    async run(_args, daemon) {
      const [report, info] = await Promise.all([daemon("getSweepReport", {}), daemon("getDaemonInfo", {})]);
      const schedule = info.sweepMinutes > 0 ? `every ${info.sweepMinutes} min; runs idle for ${info.stuckMinutes} min are stopped` : "off";
      if (!report) return { schedule, report: null, note: "No sweep has run since the daemon started. The Sweep now button in the app's Tasks tab runs one." };
      return { schedule, report };
    },
  }),
];
