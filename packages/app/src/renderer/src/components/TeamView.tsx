import { useCallback, useEffect, useState } from "react";
import type { AgentProfile, AgentRole, Project, SkillSummary, Workflow, Workspace } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { AgentForm, type AgentFormValues } from "./AgentForm";
import { Modal } from "./Modal";
import { SharedSkillsForm } from "./SharedSkillsForm";
import { WorkflowForm, type WorkflowFormValues } from "./WorkflowForm";

export const ROLE_LABELS: Record<AgentRole, string> = { plan: "Plan", dev: "Develop", review: "Review" };

interface TeamViewProps {
  onError: (error: unknown) => void;
}

interface Team {
  skills: SkillSummary[];
  agents: AgentProfile[];
  workflows: Workflow[];
  projects: Project[];
  workspaces: Workspace[];
}

type Editor =
  | { kind: "agent"; agent: AgentProfile | null }
  | { kind: "workflow"; workflow: Workflow | null }
  | { kind: "shared-skills"; workspace: Workspace }
  | null;

async function fetchTeam(): Promise<Team> {
  const [skills, agents, workflows, projects, workspaces] = await Promise.all([
    callDaemon("listSkills", {}),
    callDaemon("listAgents", {}),
    callDaemon("listWorkflows", {}),
    callDaemon("listProjects", {}),
    callDaemon("listWorkspaces", {}),
  ]);
  return { skills, agents, workflows, projects, workspaces };
}

export function TeamView({ onError }: TeamViewProps) {
  const [team, setTeam] = useState<Team | null>(null);
  const [editor, setEditor] = useState<Editor>(null);
  const closeEditor = useCallback(() => setEditor(null), []);
  const refresh = useCallback(() => fetchTeam().then(setTeam).catch(onError), [onError]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const submit = async (save: () => Promise<unknown>): Promise<boolean> => {
    try {
      await save();
      setEditor(null);
      await refresh();
      return true;
    } catch (error) {
      onError(error);
      return false;
    }
  };

  const remove = async (question: string, action: () => Promise<unknown>) => {
    if (!window.confirm(question)) return;
    try {
      await action();
      await refresh();
    } catch (error) {
      onError(error);
    }
  };

  if (!team) return <p className="muted empty">Loading the team…</p>;
  const agentName = (agentId: string) => team.agents.find((agent) => agent.id === agentId)?.name ?? "missing agent";
  const projectName = (projectId: string) => team.projects.find((project) => project.id === projectId)?.name ?? "removed repository";
  const boundDevelopers = team.agents.filter((agent) => agent.role === "dev" && agent.projectIds.length > 0);

  return (
    <div className="team">
      <section className="team-section">
        <div className="team-head">
          <h2>Agents</h2>
          <span className="muted">Each agent has a role, a model, and the skills it works with.</span>
          <button type="button" className="primary" data-testid="new-agent" onClick={() => setEditor({ kind: "agent", agent: null })}>
            + Agent
          </button>
        </div>
        <div className="team-grid">
          {team.agents.map((agent) => (
            <article className="team-card" key={agent.id} data-testid="agent-card">
              <div className="team-card-top">
                <span className={`role-tag role-${agent.role}`}>{ROLE_LABELS[agent.role]}</span>
                <strong>{agent.name}</strong>
                <span className="muted">{agent.model ?? "default model"}</span>
              </div>
              <div className="chips">
                {agent.projectIds.map((projectId) => (
                  <span className="chip chip-repo" key={projectId}>
                    {projectName(projectId)}
                  </span>
                ))}
                {agent.role === "dev" && agent.projectIds.length === 0 && <span className="muted">any repository</span>}
              </div>
              <div className="chips">
                {agent.skills.length === 0 && <span className="muted">No own skills</span>}
                {agent.skills.map((skill) => (
                  <span className="chip" key={skill}>
                    {skill}
                  </span>
                ))}
              </div>
              {agent.instructions && <p className="muted clamp-2">{agent.instructions}</p>}
              <div className="actions">
                <button type="button" onClick={() => setEditor({ kind: "agent", agent })}>
                  Edit
                </button>
                <button type="button" className="ghost" onClick={() => remove(`Delete agent ${agent.name}?`, () => callDaemon("deleteAgent", { agentId: agent.id }))}>
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="team-section">
        <div className="team-head">
          <h2>Workflows</h2>
          <span className="muted">The steps a task goes through, and who does each one.</span>
          <button type="button" className="primary" data-testid="new-workflow" disabled={team.agents.length === 0} onClick={() => setEditor({ kind: "workflow", workflow: null })}>
            + Workflow
          </button>
        </div>
        <div className="team-grid">
          {team.workflows.map((workflow) => (
            <article className="team-card" key={workflow.id} data-testid="workflow-card">
              <strong>{workflow.name}</strong>
              <ol className="workflow-steps">
                {workflow.steps.map((step) => (
                  <li key={step.role}>
                    <span className={`role-tag role-${step.role}`}>{ROLE_LABELS[step.role]}</span>
                    <span>{agentName(step.agentId)}</span>
                    {step.waitForApproval && <span className="chip">waits for you</span>}
                    {step.role === "dev" && boundDevelopers.length > 0 && (
                      <span className="muted">
                        (default; {boundDevelopers.map((agent) => `${agent.name} for ${agent.projectIds.map(projectName).join(", ")}`).join("; ")})
                      </span>
                    )}
                  </li>
                ))}
                <li>
                  <span className="role-tag">Gather</span>
                  <span className="muted">into a fleet/ branch</span>
                </li>
              </ol>
              <div className="actions">
                <button type="button" onClick={() => setEditor({ kind: "workflow", workflow })}>
                  Edit
                </button>
                <button
                  type="button"
                  className="ghost"
                  onClick={() => remove(`Delete workflow ${workflow.name}?`, () => callDaemon("deleteWorkflow", { workflowId: workflow.id }))}
                >
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="team-section">
        <div className="team-head">
          <h2>Shared skills</h2>
          <span className="muted">Skills every agent follows when it works in a workspace, on top of its own.</span>
        </div>
        <div className="team-grid">
          {team.workspaces.length === 0 && <p className="muted">No workspaces yet.</p>}
          {team.workspaces.map((workspace) => (
            <article className="team-card" key={workspace.id} data-testid="workspace-skills-card">
              <strong>{workspace.name}</strong>
              <div className="chips">
                {workspace.sharedSkills.length === 0 && <span className="muted">No shared skills</span>}
                {workspace.sharedSkills.map((skill) => (
                  <span className="chip" key={skill}>
                    {skill}
                  </span>
                ))}
              </div>
              <div className="actions">
                <button type="button" data-testid="edit-shared-skills" onClick={() => setEditor({ kind: "shared-skills", workspace })}>
                  Edit
                </button>
              </div>
            </article>
          ))}
        </div>
      </section>

      {editor?.kind === "shared-skills" && (
        <Modal title={`Shared skills for ${editor.workspace.name}`} onClose={closeEditor}>
          <SharedSkillsForm
            workspace={editor.workspace}
            skills={team.skills}
            onSubmit={(skills) => submit(() => callDaemon("saveWorkspaceSkills", { workspaceId: editor.workspace.id, skills }))}
          />
        </Modal>
      )}
      {editor?.kind === "agent" && (
        <Modal title={editor.agent ? `Edit ${editor.agent.name}` : "New agent"} onClose={closeEditor}>
          <AgentForm
            agent={editor.agent}
            skills={team.skills}
            projects={team.projects}
            onSubmit={(values: AgentFormValues) => submit(() => callDaemon("saveAgent", { agent: { id: editor.agent?.id ?? null, ...values } }))}
          />
        </Modal>
      )}
      {editor?.kind === "workflow" && (
        <Modal title={editor.workflow ? `Edit ${editor.workflow.name}` : "New workflow"} onClose={closeEditor}>
          <WorkflowForm
            workflow={editor.workflow}
            agents={team.agents}
            onSubmit={(values: WorkflowFormValues) => submit(() => callDaemon("saveWorkflow", { workflow: { id: editor.workflow?.id ?? null, ...values } }))}
          />
        </Modal>
      )}
    </div>
  );
}
