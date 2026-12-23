import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { AgentProfile, Project, PullRequestRules, RepositorySettings, TaskRisk, Workflow, Workspace } from "@agent-fleet/shared";
import { patternOf } from "./pr-metadata.ts";
import { validateLinkPath } from "./worktree-prep.ts";
import { antiStuckSchema } from "./state-store.ts";
import { z } from "zod";

export class TeamFileError extends Error {
  override name = "TeamFileError";
}

export interface TeamFileWorkspace {
  name: string;
  contextPath: string | null;
  sharedSkills: string[];
  claudeMdExcludes: string[];
}

export interface ResolvedTeam {
  agents: AgentProfile[];
  workflows: Workflow[];
  workspaces: TeamFileWorkspace[];
  repositories: RepositorySettings[];
  riskWorkflows: RiskWorkflows;
}

const ENV_NAME_PATTERN = /^[A-Z][A-Z0-9_]*$/;
const TEAM_FILE_VERSION = 1;
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
const roleSchema = z.enum(["plan", "dev", "review", "supervise"]);
const stepRoleSchema = z.enum(["plan", "dev", "review"]);
const riskWorkflowsSchema = z.object({ low: z.string().optional(), medium: z.string().optional(), high: z.string().optional() });

export type RiskWorkflows = { [Risk in TaskRisk]?: string | undefined };

const teamFileSchema = z.object({
  version: z.literal(TEAM_FILE_VERSION),
  agents: z.array(
    z.object({
      id: z.string().regex(ID_PATTERN),
      name: z.string().min(1),
      role: roleSchema,
      model: z.string().nullable().default(null),
      skills: z.array(z.string()).default([]),
      repositories: z.array(z.string()).default([]),
      allowedCommands: z.array(z.string()).default([]),
      instructions: z.string().default(""),
    }),
  ),
  workflows: z.array(
    z.object({
      id: z.string().regex(ID_PATTERN),
      name: z.string().min(1),
      steps: z.array(z.object({ role: stepRoleSchema, agent: z.string(), waitForApproval: z.boolean().default(false) })),
    }),
  ),
  workspaces: z
    .array(
      z.object({
        name: z.string(),
        context: z.string().optional(),
        sharedSkills: z.array(z.string()).default([]),
        claudeMdExcludes: z.array(z.string().min(1)).default([]),
      }),
    )
    .default([]),
  repositories: z
    .array(
      z.object({
        name: z.string(),
        link: z.array(z.string()).default([]),
        setup: z.array(z.string().min(1)).default([]),
        gates: z.array(z.string().min(1)).default([]),
        reviewRounds: z.number().int().min(1).max(30).default(20),
        landing: z.enum(["local", "pr", "pr-auto-merge"]).default("local"),
        targetBranch: z.string().min(1).nullable().default(null),
        allowedTargetBranches: z.array(z.string().min(1)).default([]),
        mergeMethod: z.enum(["squash", "merge", "rebase"]).default("squash"),
        testAccounts: z
          .array(
            z.object({
              who: z.string().min(1),
              login: z.string().regex(ENV_NAME_PATTERN, "must be the name of a variable in .env, not a value"),
              password: z.string().regex(ENV_NAME_PATTERN, "must be the name of a variable in .env, not a value"),
            }),
          )
          .default([]),
        pullRequestRules: z
          .object({
            title: z.string().min(1).optional(),
            branch: z.string().min(1).optional(),
            body: z.string().min(1).optional(),
            protectedPaths: z.array(z.string().min(1)).default([]),
            changeRequestFile: z.string().min(1).optional(),
          })
          .optional(),
        antiStuck: antiStuckSchema.optional(),
      }),
    )
    .default([]),
  riskWorkflows: riskWorkflowsSchema.default({}),
});

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function slugify(name: string): string {
  const slug = name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "agent";
}

function toPortable(path: string): string {
  return path.replaceAll("\\", "/");
}

function pullRequestRulesOf(rules: { title?: string | undefined; branch?: string | undefined; body?: string | undefined; protectedPaths: string[]; changeRequestFile?: string | undefined }): PullRequestRules {
  for (const [name, pattern] of [["title", rules.title], ["branch", rules.branch], ["body", rules.body]] as const) {
    if (!pattern) continue;
    try {
      patternOf(pattern);
    } catch (error) {
      throw new Error(`pullRequestRules.${name} is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { titlePattern: rules.title ?? null, branchPattern: rules.branch ?? null, bodyPattern: rules.body ?? null, protectedPaths: rules.protectedPaths, changeRequestFile: rules.changeRequestFile ?? null };
}

function serializePullRequestRules(rules: PullRequestRules): Record<string, unknown> {
  return {
    ...(rules.titlePattern ? { title: rules.titlePattern } : {}),
    ...(rules.branchPattern ? { branch: rules.branchPattern } : {}),
    ...(rules.bodyPattern ? { body: rules.bodyPattern } : {}),
    ...(rules.protectedPaths.length > 0 ? { protectedPaths: rules.protectedPaths } : {}),
    ...(rules.changeRequestFile ? { changeRequestFile: rules.changeRequestFile } : {}),
  };
}

export function resolveTeamFile(text: string, filePath: string, projects: readonly Project[]): ResolvedTeam {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new TeamFileError(`${filePath} is not valid JSON: ${error.message}`);
    throw error;
  }
  const parsed = teamFileSchema.safeParse(json);
  if (!parsed.success) throw new TeamFileError(`${filePath} has the wrong shape: ${z.prettifyError(parsed.error)}`);

  const projectIdByName = new Map(projects.map((project) => [project.name.toLowerCase(), project.id]));
  const agents: AgentProfile[] = parsed.data.agents.map((agent) => {
    const unknownRepositories = agent.repositories.filter((name) => !projectIdByName.has(name.toLowerCase()));
    if (unknownRepositories.length > 0) throw new TeamFileError(`Agent ${agent.name} names repositories Agent Fleet does not know: ${unknownRepositories.join(", ")}`);
    return {
      id: agent.id,
      name: agent.name,
      role: agent.role,
      model: agent.model,
      skills: agent.skills,
      instructions: agent.instructions,
      projectIds: agent.repositories.map((name) => projectIdByName.get(name.toLowerCase()) ?? ""),
      commandAllowlist: agent.allowedCommands,
    };
  });
  const agentIds = new Set(agents.map((agent) => agent.id));
  if (agentIds.size !== agents.length) throw new TeamFileError(`${filePath} uses the same agent id twice`);

  const workflows: Workflow[] = parsed.data.workflows.map((workflow) => {
    const missing = workflow.steps.filter((step) => !agentIds.has(step.agent)).map((step) => step.agent);
    if (missing.length > 0) throw new TeamFileError(`Workflow ${workflow.name} uses agents that are not in the file: ${missing.join(", ")}`);
    return { id: workflow.id, name: workflow.name, steps: workflow.steps.map((step) => ({ role: step.role, agentId: step.agent, waitForApproval: step.waitForApproval })) };
  });

  const workspaces: TeamFileWorkspace[] = parsed.data.workspaces.map((workspace) => ({
    name: workspace.name,
    contextPath: workspace.context ? (isAbsolute(workspace.context) ? workspace.context : resolve(dirname(filePath), workspace.context)) : null,
    sharedSkills: workspace.sharedSkills,
    claudeMdExcludes: workspace.claudeMdExcludes,
  }));
  const repositories: RepositorySettings[] = parsed.data.repositories.map((repository) => {
    const projectId = projectIdByName.get(repository.name.toLowerCase());
    if (!projectId) throw new TeamFileError(`Repository settings name a repository Agent Fleet does not know: ${repository.name}`);
    try {
      return {
        projectId,
        linkPaths: repository.link.map(validateLinkPath),
        setupCommands: repository.setup,
        gates: repository.gates,
        reviewRounds: repository.reviewRounds,
        landing: repository.landing,
        targetBranch: repository.targetBranch,
        allowedTargetBranches: repository.allowedTargetBranches,
        mergeMethod: repository.mergeMethod,
        testAccounts: repository.testAccounts.map((account) => ({ who: account.who, loginEnv: account.login, passwordEnv: account.password })),
        ...(repository.pullRequestRules ? { pullRequestRules: pullRequestRulesOf(repository.pullRequestRules) } : {}),
        ...(repository.antiStuck ? { antiStuck: repository.antiStuck } : {}),
      };
    } catch (error) {
      if (error instanceof Error) throw new TeamFileError(`Repository ${repository.name}: ${error.message}`);
      throw error;
    }
  });
  const workflowIds = new Set(workflows.map((workflow) => workflow.id));
  const unknownRiskWorkflows = Object.values(parsed.data.riskWorkflows).filter((workflowId) => workflowId && !workflowIds.has(workflowId));
  if (unknownRiskWorkflows.length > 0) throw new TeamFileError(`riskWorkflows names workflows that are not in the file: ${unknownRiskWorkflows.join(", ")}`);
  return { agents, workflows, workspaces, repositories, riskWorkflows: parsed.data.riskWorkflows };
}

export function serializeTeam(
  team: { agents: readonly AgentProfile[]; workflows: readonly Workflow[]; repositories: readonly RepositorySettings[]; riskWorkflows: RiskWorkflows },
  workspaces: readonly Workspace[],
  projects: readonly Project[],
  filePath: string,
): string {
  const projectName = (projectId: string) => projects.find((project) => project.id === projectId)?.name ?? projectId;
  const document = {
    version: TEAM_FILE_VERSION,
    agents: team.agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      role: agent.role,
      model: agent.model,
      skills: agent.skills,
      repositories: agent.projectIds.map(projectName),
      allowedCommands: agent.commandAllowlist,
      instructions: agent.instructions,
    })),
    workflows: team.workflows.map((workflow) => ({
      id: workflow.id,
      name: workflow.name,
      steps: workflow.steps.map((step) => ({ role: step.role, agent: step.agentId, waitForApproval: step.waitForApproval })),
    })),
    workspaces: workspaces.map((workspace) => ({
      name: workspace.name,
      ...(workspace.contextPath ? { context: toPortable(relative(dirname(filePath), workspace.contextPath)) } : {}),
      sharedSkills: workspace.sharedSkills,
      ...(workspace.claudeMdExcludes.length > 0 ? { claudeMdExcludes: workspace.claudeMdExcludes } : {}),
    })),
    repositories: team.repositories.map((repository) => ({
      name: projectName(repository.projectId),
      link: repository.linkPaths,
      setup: repository.setupCommands,
      ...(repository.gates.length > 0 ? { gates: repository.gates } : {}),
      reviewRounds: repository.reviewRounds,
      landing: repository.landing,
      targetBranch: repository.targetBranch,
      allowedTargetBranches: repository.allowedTargetBranches,
      mergeMethod: repository.mergeMethod,
      ...((repository.testAccounts ?? []).length > 0 ? { testAccounts: (repository.testAccounts ?? []).map((account) => ({ who: account.who, login: account.loginEnv, password: account.passwordEnv })) } : {}),
      ...(repository.pullRequestRules ? { pullRequestRules: serializePullRequestRules(repository.pullRequestRules) } : {}),
      ...(repository.antiStuck ? { antiStuck: repository.antiStuck } : {}),
    })),
    riskWorkflows: team.riskWorkflows,
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

export async function readTeamFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}

export async function writeTeamFile(filePath: string, text: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, text, "utf8");
}
