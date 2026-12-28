import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentProfile, AgentRole, SkillSummary, StepRole, Workflow, WorkflowStep } from "@agent-fleet/shared";
import { ANY_COMMAND } from "./command-rules.ts";

export class TeamError extends Error {
  override name = "TeamError";
}

export interface SkillCatalog {
  listSkills(): Promise<SkillSummary[]>;
}

export type AgentDraft = Omit<AgentProfile, "id"> & { id: string | null };
export type WorkflowDraft = Omit<Workflow, "id"> & { id: string | null };

const SKILL_FILE_NAME = "SKILL.md";
const MAX_NAME_LENGTH = 80;
const MAX_INSTRUCTIONS_LENGTH = 10_000;
const MODEL_PATTERN = /^[A-Za-z0-9._[\]-]+$/;
const MAX_ALLOWED_COMMANDS = 20;
const MAX_COMMAND_LENGTH = 120;
const ALLOWED_COMMAND_PATTERN = /^[A-Za-z0-9._/:@=+-]+( (?:[A-Za-z0-9._/:@=+-]+|"[A-Za-z0-9._/:@=+ -]+"))+$/;
const STEP_POSITION: Record<StepRole, number> = { plan: 0, dev: 1, review: 2 };
const FRONTMATTER_PATTERN = /^﻿?---\r?\n([\s\S]*?)\r?\n---/;

export const ROLE_LABELS: Record<AgentRole, string> = { plan: "Plan", dev: "Develop", review: "Review", supervise: "Supervise" };

type DefaultAgent = Pick<AgentProfile, "id" | "name" | "role" | "skills"> & { commandAllowlist?: string[] };

const DEFAULT_AGENTS: readonly DefaultAgent[] = [
  { id: "supervisor", name: "Supervisor", role: "supervise", skills: ["af-write-requirement"] },
  { id: "planner", name: "Planner", role: "plan", skills: ["af-planning", "af-review-adversarial-general"] },
  { id: "developer", name: "Developer", role: "dev", skills: ["af-start-coding", "af-debugging"], commandAllowlist: [ANY_COMMAND] },
  { id: "reviewer", name: "Reviewer", role: "review", skills: ["af-review-diff"] },
  { id: "deep-reviewer", name: "Deep reviewer", role: "review", skills: ["af-review-diff", "af-review-edge-case-hunter", "af-review-verification-gap"] },
];

const PLAN_STEP: WorkflowStep = { role: "plan", agentId: "planner", waitForApproval: false };
const DEV_STEP: WorkflowStep = { role: "dev", agentId: "developer", waitForApproval: false };
const REVIEW_STEP: WorkflowStep = { role: "review", agentId: "reviewer", waitForApproval: false };
const DEEP_REVIEW_STEP: WorkflowStep = { role: "review", agentId: "deep-reviewer", waitForApproval: false };

// A task is matched to a workflow by these ids, and "Store in a file" derives each id again from the
// name: a name that does not slugify to its id would lose the match there.
export function createDefaultTeam(): { agents: AgentProfile[]; workflows: Workflow[] } {
  return {
    // Keys in the order of the state file's schema: another order would change the file at the next start.
    agents: DEFAULT_AGENTS.map(({ id, name, role, skills, commandAllowlist = [] }) => ({ id, name, role, model: null, skills: [...skills], instructions: "", projectIds: [], commandAllowlist: [...commandAllowlist] })),
    workflows: [
      { id: "quick", name: "Quick", steps: [{ ...DEV_STEP }, { ...REVIEW_STEP }] },
      { id: "standard", name: "Standard", steps: [{ ...PLAN_STEP }, { ...DEV_STEP }, { ...REVIEW_STEP }] },
      { id: "high-risk", name: "High risk", steps: [{ ...PLAN_STEP }, { ...DEV_STEP }, { ...DEEP_REVIEW_STEP }] },
    ],
  };
}

function readFrontmatterField(frontmatter: string, field: string): string | null {
  const line = frontmatter.split(/\r?\n/).find((candidate) => candidate.startsWith(`${field}:`));
  if (!line) return null;
  const value = line.slice(field.length + 1).trim().replace(/^["']|["']$/g, "");
  return value.length > 0 && value !== ">" && value !== "|" ? value : null;
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function isNotADirectory(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOTDIR";
}

export class DirectorySkillCatalog implements SkillCatalog {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async listSkills(): Promise<SkillSummary[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch((error: unknown) => {
      if (isFileNotFound(error) || isNotADirectory(error)) return [];
      throw error;
    });
    const skills: SkillSummary[] = [];
    for (const entry of entries.filter((candidate) => candidate.isDirectory())) {
      const text = await readFile(join(this.root, entry.name, SKILL_FILE_NAME), "utf8").catch((error: unknown) => {
        if (isFileNotFound(error)) return null;
        throw error;
      });
      if (text === null) continue;
      const frontmatter = FRONTMATTER_PATTERN.exec(text)?.[1] ?? "";
      skills.push({ name: readFrontmatterField(frontmatter, "name") ?? entry.name, description: readFrontmatterField(frontmatter, "description") ?? "" });
    }
    return skills.sort((left, right) => left.name.localeCompare(right.name));
  }
}

function normalizeAllowlist(commands: readonly string[]): string[] {
  const normalized = [...new Set(commands.map((command) => command.trim().replace(/\s+/g, " ")).filter((command) => command.length > 0))];
  if (normalized.length > MAX_ALLOWED_COMMANDS) throw new TeamError(`An agent can have at most ${MAX_ALLOWED_COMMANDS} allowed commands`);
  const invalid = normalized.filter((command) => command !== ANY_COMMAND && (command.length > MAX_COMMAND_LENGTH || !ALLOWED_COMMAND_PATTERN.test(command)));
  if (invalid.length > 0) {
    throw new TeamError(
      `Allowed commands must be a program plus at least one subcommand or flag (e.g. "pnpm test"), without shell characters like ; & | $ > <, and with double quotes only around a whole argument such as a path with spaces: ${invalid.join(", ")}`,
    );
  }
  return normalized;
}

function requireName(name: string, kind: string): string {
  const trimmed = name.trim();
  if (!trimmed) throw new TeamError(`A ${kind} needs a name`);
  if (trimmed.length > MAX_NAME_LENGTH) throw new TeamError(`${kind} names are limited to ${MAX_NAME_LENGTH} characters`);
  return trimmed;
}

export class TeamRegistry {
  private readonly agents: Map<string, AgentProfile>;
  private readonly workflows: Map<string, Workflow>;
  private readonly catalog: SkillCatalog;
  private readonly createId: () => string;

  constructor(team: { agents: readonly AgentProfile[]; workflows: readonly Workflow[] }, catalog: SkillCatalog, createId: () => string) {
    this.agents = new Map(team.agents.map((agent) => [agent.id, agent]));
    this.workflows = new Map(team.workflows.map((workflow) => [workflow.id, workflow]));
    this.catalog = catalog;
    this.createId = createId;
  }

  listSkills(): Promise<SkillSummary[]> {
    return this.catalog.listSkills();
  }

  listAgents(): AgentProfile[] {
    return [...this.agents.values()];
  }

  listWorkflows(): Workflow[] {
    return [...this.workflows.values()];
  }

  requireAgent(agentId: string): AgentProfile {
    const agent = this.agents.get(agentId);
    if (!agent) throw new TeamError(`Agent ${agentId} does not exist`);
    return agent;
  }

  devAgentFor(projectId: string): AgentProfile | undefined {
    return this.listAgents().find((agent) => agent.role === "dev" && agent.projectIds.includes(projectId));
  }

  developerFor(projectId: string): AgentProfile | undefined {
    return this.devAgentFor(projectId) ?? this.listAgents().find((agent) => agent.role === "dev" && agent.projectIds.length === 0);
  }

  async assertSkillsInstalled(skills: readonly string[]): Promise<void> {
    const installed = new Set((await this.catalog.listSkills()).map((skill) => skill.name));
    const missing = skills.filter((skill) => !installed.has(skill));
    if (missing.length > 0) throw new TeamError(`These skills are not installed: ${missing.join(", ")}`);
  }

  goalWorkflow(options: { includeReview: boolean }): Workflow {
    const developer = this.listAgents().find((agent) => agent.role === "dev");
    if (!developer) throw new TeamError("A goal task needs at least one Develop agent; add one in the Team tab");
    const steps: WorkflowStep[] = [{ role: "dev", agentId: developer.id, waitForApproval: false }];
    if (options.includeReview) {
      const reviewer = this.listAgents().find((agent) => agent.role === "review");
      if (!reviewer) throw new TeamError("Reviewing a goal task needs a Review agent; add one in the Team tab");
      steps.push({ role: "review", agentId: reviewer.id, waitForApproval: false });
    }
    return { id: "goal", name: options.includeReview ? "Goal, then review" : "Goal", steps };
  }

  requireWorkflow(workflowId: string): Workflow {
    const workflow = this.workflows.get(workflowId);
    if (!workflow) throw new TeamError(`Workflow ${workflowId} does not exist`);
    return workflow;
  }

  async saveAgent(draft: AgentDraft, knownProjectIds: ReadonlySet<string>): Promise<AgentProfile> {
    if (draft.id) this.requireAgent(draft.id);
    const agent = await this.buildAgent(draft, draft.id ?? this.createId(), knownProjectIds);
    if (draft.id) this.assertRoleChangeKeepsWorkflowsValid(draft.id, draft.role);
    this.agents.set(agent.id, agent);
    return agent;
  }

  async replaceAll(team: { agents: readonly AgentProfile[]; workflows: readonly Workflow[] }, knownProjectIds: ReadonlySet<string>): Promise<void> {
    const staged = new TeamRegistry({ agents: [], workflows: [] }, this.catalog, this.createId);
    for (const agent of team.agents) {
      if (staged.agents.has(agent.id)) throw new TeamError(`Agent id ${agent.id} is used twice`);
      staged.agents.set(agent.id, await staged.buildAgent(agent, agent.id, knownProjectIds));
    }
    for (const workflow of team.workflows) {
      if (staged.workflows.has(workflow.id)) throw new TeamError(`Workflow id ${workflow.id} is used twice`);
      staged.workflows.set(workflow.id, { id: workflow.id, name: requireName(workflow.name, "workflow"), steps: staged.validateSteps(workflow.steps) });
    }
    this.agents.clear();
    this.workflows.clear();
    for (const agent of staged.listAgents()) this.agents.set(agent.id, agent);
    for (const workflow of staged.listWorkflows()) this.workflows.set(workflow.id, workflow);
  }

  private async buildAgent(draft: Omit<AgentProfile, "id">, id: string, knownProjectIds: ReadonlySet<string>): Promise<AgentProfile> {
    const name = requireName(draft.name, "agent");
    const model = draft.model?.trim() || null;
    if (model && !MODEL_PATTERN.test(model)) throw new TeamError(`"${model}" is not a model name`);
    if (draft.instructions.length > MAX_INSTRUCTIONS_LENGTH) throw new TeamError(`Agent instructions are limited to ${MAX_INSTRUCTIONS_LENGTH} characters`);
    const skills = [...new Set(draft.skills)];
    await this.assertSkillsInstalled(skills);
    const projectIds = [...new Set(draft.projectIds)];
    const commandAllowlist = normalizeAllowlist(draft.commandAllowlist);
    this.assertBindingsValid(id, draft.role, projectIds, knownProjectIds);
    return { id, name, role: draft.role, model, skills, instructions: draft.instructions.trim(), projectIds, commandAllowlist };
  }

  deleteAgent(agentId: string): void {
    this.requireAgent(agentId);
    const users = this.listWorkflows().filter((workflow) => workflow.steps.some((step) => step.agentId === agentId));
    if (users.length > 0) throw new TeamError(`The agent is used by: ${users.map((workflow) => workflow.name).join(", ")}`);
    this.agents.delete(agentId);
  }

  saveWorkflow(draft: WorkflowDraft): Workflow {
    if (draft.id) this.requireWorkflow(draft.id);
    const workflow: Workflow = { id: draft.id ?? this.createId(), name: requireName(draft.name, "workflow"), steps: this.validateSteps(draft.steps) };
    this.workflows.set(workflow.id, workflow);
    return workflow;
  }

  deleteWorkflow(workflowId: string): void {
    this.requireWorkflow(workflowId);
    this.workflows.delete(workflowId);
  }

  private validateSteps(steps: readonly WorkflowStep[]): WorkflowStep[] {
    if (steps.length === 0) throw new TeamError("A workflow needs at least one step");
    steps.forEach((step, index) => {
      const agent = this.requireAgent(step.agentId);
      if (agent.role !== step.role) throw new TeamError(`${agent.name} is a ${ROLE_LABELS[agent.role]} agent and cannot run the ${ROLE_LABELS[step.role]} step`);
      const previous = steps[index - 1];
      if (previous && STEP_POSITION[previous.role] >= STEP_POSITION[step.role]) throw new TeamError("Steps run in the order Plan, Develop, Review, each at most once");
    });
    const hasReview = steps.some((step) => step.role === "review");
    if (hasReview && !steps.some((step) => step.role === "dev")) throw new TeamError("A Review step needs a Develop step to review");
    return steps.map((step) => ({ role: step.role, agentId: step.agentId, waitForApproval: step.waitForApproval }));
  }

  private assertBindingsValid(agentId: string | null, role: AgentRole, projectIds: readonly string[], knownProjectIds: ReadonlySet<string>): void {
    if (projectIds.length === 0) return;
    if (role !== "dev") throw new TeamError("Only Develop agents can be bound to repositories");
    const unknown = projectIds.filter((projectId) => !knownProjectIds.has(projectId));
    if (unknown.length > 0) throw new TeamError(`Unknown repositories: ${unknown.join(", ")}`);
    const taken = this.listAgents().find((agent) => agent.id !== agentId && agent.role === "dev" && agent.projectIds.some((projectId) => projectIds.includes(projectId)));
    if (taken) throw new TeamError(`${taken.name} is already the developer for one of these repositories`);
  }

  private assertRoleChangeKeepsWorkflowsValid(agentId: string, role: AgentRole): void {
    const conflicting = this.listWorkflows().filter((workflow) => workflow.steps.some((step) => step.agentId === agentId && step.role !== role));
    if (conflicting.length > 0) throw new TeamError(`Changing the role would break: ${conflicting.map((workflow) => workflow.name).join(", ")}`);
  }
}
