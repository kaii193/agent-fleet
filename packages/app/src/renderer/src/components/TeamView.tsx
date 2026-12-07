import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { AgentProfile, AgentRole, IssueSource, Project, SkillSummary, TeamFileStatus, Workflow, Workspace } from "@agent-fleet/shared";
import { callDaemon } from "../daemon-api";
import { AgentForm, type AgentFormValues } from "./AgentForm";
import { IssueSourceForm, type IssueSourceValues } from "./IssueSourceForm";
import { Modal } from "./Modal";
import { TeamFileBar } from "./TeamFileBar";
import { describeModel } from "./models";
import { SharedSkillsForm } from "./SharedSkillsForm";
import { WorkflowForm, type WorkflowFormValues } from "./WorkflowForm";
import { RoleIcon } from "./RoleIcon";

export const ROLE_LABELS: Record<AgentRole, string> = { plan: "Plan", dev: "Develop", review: "Review", supervise: "Supervise" };
const ROLE_ORDER: readonly AgentRole[] = ["supervise", "plan", "dev", "review"];
const ROLE_SECTION_TITLES: Record<AgentRole, string> = {
  supervise: "Checks new tasks",
  plan: "Plans",
  dev: "Develops (one per repository)",
  review: "Reviews",
};
const COMMAND_PATH_PATTERN = /"?[A-Za-z]:[\\/][^"]*[\\/]([^"\\/]+)"?/g;

function shortCommand(command: string): string {
  return command.replace(COMMAND_PATH_PATTERN, "$1");
}

interface TeamViewProps {
  onError: (error: unknown) => void;
  section: "agents" | "workflows";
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
  addLabel?: string | undefined;
  addTestId?: string | undefined;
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

export function TeamView({ onError, section }: TeamViewProps) {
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
  const supervisor = team.agents.find((agent) => agent.role === "supervise");

  return (
    <div className="team">
      <TeamFileBar status={team.teamFile} onSetPath={(path) => submit(() => callDaemon("setTeamFile", { path }))} />
      {section === "workflows" && (
      <TeamSection
        title="How tasks flow"
        addLabel="New workflow"
        addTestId="new-workflow"
        onAdd={team.agents.length > 0 ? () => setEditor({ kind: "workflow", workflow: null }) : undefined}
      >
        {team.workflows.map((workflow) => (
          <button type="button" className="team-card workflow-card" key={workflow.id} data-testid="workflow-card" onClick={() => setEditor({ kind: "workflow", workflow })}>
            <strong>{workflow.name}</strong>
            <span className="pipeline">
              {supervisor && (
                <span className="pipeline-step">
                  <RoleIcon kind="supervise" />
                  <span className="pipeline-label">Check</span>
                  <span className="muted">{supervisor.name}</span>
                </span>
              )}
              {workflow.steps.map((step) => (
                <span key={step.role} className="pipeline-step" title={step.waitForApproval ? "Waits for your approval" : undefined}>
                  <RoleIcon kind={step.role} />
                  <span className="pipeline-label">
                    {ROLE_LABELS[step.role]}
                    {step.waitForApproval ? " ⏸" : ""}
                  </span>
                  <span className="muted">{step.role === "dev" ? "repo developer" : agentName(step.agentId)}</span>
                </span>
              ))}
              <span className="pipeline-step">
                <RoleIcon kind="pull-request" />
                <span className="pipeline-label">Pull request</span>
                <span className="muted">opened by Agent Fleet</span>
              </span>
            </span>
          </button>
        ))}
      </TeamSection>
      )}

      {section === "agents" && ROLE_ORDER.map((role) => {
        const agents = team.agents.filter((agent) => agent.role === role);
        if (agents.length === 0) return null;
        return (
          <TeamSection
            key={role}
            title={ROLE_SECTION_TITLES[role]}
            addLabel={role === "dev" ? "New agent" : undefined}
            addTestId={role === "dev" ? "new-agent" : undefined}
            onAdd={role === "dev" ? () => setEditor({ kind: "agent", agent: null }) : undefined}
          >
            {agents.map((agent) => (
              <button type="button" className="team-card agent-card" key={agent.id} data-testid="agent-card" onClick={() => setEditor({ kind: "agent", agent })}>
                <span className="team-card-top">
                  <span className="agent-spark" aria-hidden="true">
                    ✳
                  </span>
                  <strong>{agent.name}</strong>
                  <span className="model-badge">{describeModel(agent.model)}</span>
                </span>
                <span className="agent-scope">{agent.projectIds.length > 0 ? agent.projectIds.map(projectName).join(", ") : "all repositories"}</span>
                <span className="chips">
                  <Chips items={agent.skills} />
                  {agent.skills.length === 0 && <span className="muted">no extra skills</span>}
                </span>
                {agent.commandAllowlist.length > 0 && (
                  <span className="muted agent-commands" title={agent.commandAllowlist.join("\n")}>
                    may run {agent.commandAllowlist.length} command{agent.commandAllowlist.length === 1 ? "" : "s"}: {agent.commandAllowlist.map(shortCommand).join(", ")}
                  </span>
                )}
              </button>
            ))}
          </TeamSection>
        );
      })}

      {section === "agents" && (
      <TeamSection title="Skills every agent uses">
        {team.workspaces.map((workspace) => (
          <button
            type="button"
            className="team-card"
            key={workspace.id}
            data-testid="workspace-skills-card"
            onClick={() => setEditor({ kind: "shared-skills", workspace })}
          >
            <strong>{workspace.name}</strong>
            <span className="muted">Every agent working in {workspace.name} loads these on top of its own skills.</span>
            <span className="chips">
              {workspace.sharedSkills.length === 0 && <span className="muted">None</span>}
              <Chips items={workspace.sharedSkills} />
            </span>
          </button>
        ))}
      </TeamSection>
      )}

      {section === "workflows" && (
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
      )}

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
