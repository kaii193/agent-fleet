import { useCallback, useEffect, useState } from "react";
import type { AgentProfile, AgentRole, SkillSummary, Workflow } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { AgentForm, type AgentFormValues } from "./AgentForm";
import { Modal } from "./Modal";
import { WorkflowForm, type WorkflowFormValues } from "./WorkflowForm";

export const ROLE_LABELS: Record<AgentRole, string> = { plan: "Plan", dev: "Develop", review: "Review" };

interface TeamViewProps {
  onError: (error: unknown) => void;
}

interface Team {
  skills: SkillSummary[];
  agents: AgentProfile[];
  workflows: Workflow[];
}

type Editor = { kind: "agent"; agent: AgentProfile | null } | { kind: "workflow"; workflow: Workflow | null } | null;

async function fetchTeam(): Promise<Team> {
  const [skills, agents, workflows] = await Promise.all([callDaemon("listSkills", {}), callDaemon("listAgents", {}), callDaemon("listWorkflows", {})]);
  return { skills, agents, workflows };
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
                {agent.skills.length === 0 && <span className="muted">No skills</span>}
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

      {editor?.kind === "agent" && (
        <Modal title={editor.agent ? `Edit ${editor.agent.name}` : "New agent"} onClose={closeEditor}>
          <AgentForm
            agent={editor.agent}
            skills={team.skills}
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
