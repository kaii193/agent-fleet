import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AgentProfile, AgentRole, IssueSource, Project, SkillSummary, TeamFileStatus, Workflow, Workspace, WorkerInfo } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { AgentForm, type AgentFormValues } from "./AgentForm";
import { IssueSourceForm, type IssueSourceValues } from "./IssueSourceForm";
import { Modal } from "./Modal";
import { TeamFileBar } from "./TeamFileBar";
import { describeModel } from "./models";
import { SharedSkillsForm } from "./SharedSkillsForm";
import { WorkflowForm, type WorkflowFormValues } from "./WorkflowForm";

export const ROLE_LABELS: Record<AgentRole, string> = { plan: "Plan", dev: "Develop", review: "Review", supervise: "Supervise" };

interface TeamViewProps {
  onError: (error: unknown) => void;
  workers: readonly WorkerInfo[];
}

interface Team {
  skills: SkillSummary[];
  agents: AgentProfile[];
  workflows: Workflow[];
  projects: Project[];
  workspaces: Workspace[];
  issueSources: IssueSource[];
  teamFile: TeamFileStatus;
}

type Editor =
  | { kind: "agent"; agent: AgentProfile | null }
  | { kind: "workflow"; workflow: Workflow | null }
  | { kind: "shared-skills"; workspace: Workspace }
  | { kind: "issue-source"; project: Project }
  | null;

async function fetchTeam(): Promise<Team> {
  const [skills, agents, workflows, projects, workspaces, issueSources, teamFile] = await Promise.all([
    callDaemon("listSkills", {}),
    callDaemon("listAgents", {}),
    callDaemon("listWorkflows", {}),
    callDaemon("listProjects", {}),
    callDaemon("listWorkspaces", {}),
    callDaemon("listIssueSources", {}),
    callDaemon("getTeamFile", {}),
  ]);
  return { skills, agents, workflows, projects, workspaces, issueSources, teamFile };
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

export function TeamView({ onError, workers }: TeamViewProps) {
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
      <TeamFileBar status={team.teamFile} onSetPath={(path) => submit(() => callDaemon("setTeamFile", { path }))} />
      <TeamSection title="Agents" addLabel="New agent" addTestId="new-agent" onAdd={() => setEditor({ kind: "agent", agent: null })}>
        {team.agents.map((agent) => (
          <button type="button" className="team-card" key={agent.id} data-testid="agent-card" onClick={() => setEditor({ kind: "agent", agent })}>
            <span className="team-card-top">
              <span className={`role-tag role-${agent.role}`}>{ROLE_LABELS[agent.role]}</span>
              <strong>{agent.name}</strong>
              <span className="muted">{describeModel(agent.model)}</span>
            </span>
            <span className="chips">
              <Chips items={agent.projectIds.map(projectName)} className="chip chip-repo" />
              <Chips items={agent.skills} />
              <Chips items={agent.commandAllowlist.map((command) => `$ ${command}`)} className="chip chip-command" />
            </span>
          </button>
        ))}
      </TeamSection>

      <TeamSection title="Workers">
        {workers.length === 0 ? (
          <p className="muted">No worker is running. The PR Reviewer Worker is off when AGENT_FLEET_PR_REVIEW_MINUTES is 0.</p>
        ) : (
          workers.map((worker) => (
            <div className="team-card" key={worker.id} data-testid="worker-card">
              <span className="team-card-top">
                <span className="role-tag role-worker">{worker.team}</span>
                <strong>{worker.name}</strong>
                <span className="muted">
                  {worker.mode} mode · every {worker.intervalMinutes} min · reviews with {worker.agentId ? agentName(worker.agentId) : "the default model"}
                </span>
              </span>
              <span className="muted">{worker.description}</span>
            </div>
          ))
        )}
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

      <TeamSection title="GitHub issues">
        {team.projects.map((project) => {
          const source = team.issueSources.find((candidate) => candidate.projectId === project.id);
          const workflowName = team.workflows.find((workflow) => workflow.id === source?.workflowId)?.name ?? "missing workflow";
          return (
            <button type="button" className="team-card" key={project.id} data-testid="issue-source-card" onClick={() => setEditor({ kind: "issue-source", project })}>
              <strong>{project.name}</strong>
              <span className="chips">
                {!source && <span className="muted">Off</span>}
                {source && <span className="chip">label: {source.label}</span>}
                {source && <span className="chip">{workflowName}</span>}
                {source && !source.isEnabled && <span className="chip">paused</span>}
              </span>
              {source?.lastError && <span className="failure clamp-2">{source.lastError}</span>}
            </button>
          );
        })}
      </TeamSection>

      {editor?.kind === "issue-source" && (
        <Modal title={`GitHub issues for ${editor.project.name}`} onClose={closeEditor}>
          <IssueSourceForm
            project={editor.project}
            source={team.issueSources.find((candidate) => candidate.projectId === editor.project.id) ?? null}
            workflows={team.workflows}
            onSubmit={(values: IssueSourceValues) => submit(() => callDaemon("saveIssueSource", { source: values }))}
            onCheckNow={(projectId) => submit(() => callDaemon("pollIssueSource", { projectId }))}
            onDelete={(projectId) => remove("Stop turning this repository's issues into tasks?", () => callDaemon("deleteIssueSource", { projectId }))}
          />
        </Modal>
      )}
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
