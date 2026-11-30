import { useCallback, useEffect, useState, type ReactNode } from "react";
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

interface TeamSectionProps {
  title: string;
  addLabel?: string;
  addTestId?: string;
  onAdd?: (() => void) | undefined;
  children: ReactNode;
}

function TeamSection({ title, addLabel, addTestId, onAdd, children }: TeamSectionProps) {
  return (
    <section className="team-section">
      <div className="team-head">
        <h2>{title}</h2>
        {onAdd && (
          <button type="button" className="ghost add-button" data-testid={addTestId} title={addLabel} aria-label={addLabel} onClick={onAdd}>
            +
          </button>
        )}
      </div>
      <div className="team-grid">{children}</div>
    </section>
  );
}

function Chips({ items, className = "chip" }: { items: readonly string[]; className?: string }) {
  return (
    <>
      {items.map((item) => (
        <span className={className} key={item}>
          {item}
        </span>
      ))}
    </>
  );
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

  const remove = (question: string, action: () => Promise<unknown>) => {
    if (!window.confirm(question)) return Promise.resolve(false);
    return submit(action);
  };

  if (!team) return <p className="muted empty">Loading the team…</p>;
  const agentName = (agentId: string) => team.agents.find((agent) => agent.id === agentId)?.name ?? "missing agent";
  const projectName = (projectId: string) => team.projects.find((project) => project.id === projectId)?.name ?? "removed repository";

  return (
    <div className="team">
      <TeamSection title="Agents" addLabel="New agent" addTestId="new-agent" onAdd={() => setEditor({ kind: "agent", agent: null })}>
        {team.agents.map((agent) => (
          <button type="button" className="team-card" key={agent.id} data-testid="agent-card" onClick={() => setEditor({ kind: "agent", agent })}>
            <span className="team-card-top">
              <span className={`role-tag role-${agent.role}`}>{ROLE_LABELS[agent.role]}</span>
              <strong>{agent.name}</strong>
              {agent.model && <span className="muted">{agent.model}</span>}
            </span>
            <span className="chips">
              <Chips items={agent.projectIds.map(projectName)} className="chip chip-repo" />
              <Chips items={agent.skills} />
              <Chips items={agent.commandAllowlist.map((command) => `$ ${command}`)} className="chip chip-command" />
            </span>
          </button>
        ))}
      </TeamSection>

      <TeamSection
        title="Workflows"
        addLabel="New workflow"
        addTestId="new-workflow"
        onAdd={team.agents.length > 0 ? () => setEditor({ kind: "workflow", workflow: null }) : undefined}
      >
        {team.workflows.map((workflow) => (
          <button type="button" className="team-card" key={workflow.id} data-testid="workflow-card" onClick={() => setEditor({ kind: "workflow", workflow })}>
            <strong>{workflow.name}</strong>
            <span className="workflow-flow">
              {workflow.steps.map((step) => (
                <span key={step.role} className="flow-step" title={step.waitForApproval ? "Waits for your approval" : undefined}>
                  <span className={`role-tag role-${step.role}`}>{ROLE_LABELS[step.role]}</span>
                  <span className="muted">
                    {agentName(step.agentId)}
                    {step.waitForApproval ? " ⏸" : ""}
                  </span>
                </span>
              ))}
            </span>
          </button>
        ))}
      </TeamSection>

      <TeamSection title="Shared skills">
        {team.workspaces.map((workspace) => (
          <button
            type="button"
            className="team-card"
            key={workspace.id}
            data-testid="workspace-skills-card"
            onClick={() => setEditor({ kind: "shared-skills", workspace })}
          >
            <strong>{workspace.name}</strong>
            <span className="chips">
              {workspace.sharedSkills.length === 0 && <span className="muted">None</span>}
              <Chips items={workspace.sharedSkills} />
            </span>
          </button>
        ))}
      </TeamSection>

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
        <Modal title={editor.agent ? editor.agent.name : "New agent"} onClose={closeEditor}>
          <AgentForm
            agent={editor.agent}
            skills={team.skills}
            projects={team.projects}
            onSubmit={(values: AgentFormValues) => submit(() => callDaemon("saveAgent", { agent: { id: editor.agent?.id ?? null, ...values } }))}
            onDelete={editor.agent ? (agentId) => remove("Delete this agent?", () => callDaemon("deleteAgent", { agentId })) : undefined}
          />
        </Modal>
      )}
      {editor?.kind === "workflow" && (
        <Modal title={editor.workflow ? editor.workflow.name : "New workflow"} onClose={closeEditor}>
          <WorkflowForm
            workflow={editor.workflow}
            agents={team.agents}
            onSubmit={(values: WorkflowFormValues) => submit(() => callDaemon("saveWorkflow", { workflow: { id: editor.workflow?.id ?? null, ...values } }))}
            onDelete={editor.workflow ? (workflowId) => remove("Delete this workflow?", () => callDaemon("deleteWorkflow", { workflowId })) : undefined}
          />
        </Modal>
      )}
    </div>
  );
}
