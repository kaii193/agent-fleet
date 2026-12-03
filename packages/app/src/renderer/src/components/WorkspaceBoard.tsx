import { useState, type FormEvent } from "react";
import type { AgentProfile, Project, Run, Task, Workspace } from "@agent-fleet/shared";
import type { ContextStatus } from "../app-state";
import type { WorkspaceGroup } from "../console-model";
import { RunsTable } from "./RunsTable";

interface WorkspaceBoardProps {
  groups: readonly WorkspaceGroup[];
  unassignedProjects: readonly Project[];
  contextStatus: Readonly<Record<string, ContextStatus>>;
  runs: readonly Run[];
  tasks: readonly Task[];
  agents: readonly AgentProfile[];
  selectedRunId: string | null;
  now: Date;
  onSelectRun: (runId: string) => void;
  onEditContext: (workspaceId: string) => void;
  onAddRepo: (workspaceId: string, projectId: string, role: string, hint: string) => Promise<void>;
}

interface AddRepoFormProps {
  workspace: Workspace;
  candidates: readonly Project[];
  onAddRepo: WorkspaceBoardProps["onAddRepo"];
}

function AddRepoForm({ workspace, candidates, onAddRepo }: AddRepoFormProps) {
  const [projectId, setProjectId] = useState("");
  const [role, setRole] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const chosenProjectId = projectId || candidates[0]?.id || "";

  if (candidates.length === 0) return null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await onAddRepo(workspace.id, chosenProjectId, role, "");
    setRole("");
    setProjectId("");
    setIsOpen(false);
  };

  if (!isOpen) {
    return (
      <button type="button" className="add-repo-toggle" data-testid="open-add-repo" onClick={() => setIsOpen(true)}>
        + Add repository
      </button>
    );
  }

  return (
    <form className="add-repo" onSubmit={submit}>
      <select aria-label="Project to add" value={chosenProjectId} onChange={(event) => setProjectId(event.target.value)}>
        {candidates.map((project) => (
          <option key={project.id} value={project.id}>
            {project.name}
          </option>
        ))}
      </select>
      <input aria-label="Role" placeholder="role, e.g. backend" value={role} onChange={(event) => setRole(event.target.value)} />
      <button type="submit" className="primary" disabled={!role.trim()}>
        Add
      </button>
      <button type="button" className="ghost" onClick={() => setIsOpen(false)}>
        Cancel
      </button>
    </form>
  );
}

export function WorkspaceBoard(props: WorkspaceBoardProps) {
  const { groups, unassignedProjects, contextStatus, runs, tasks, agents, selectedRunId, now, onSelectRun, onEditContext, onAddRepo } = props;

  if (groups.length === 0) return <p className="muted empty">Add a git repository on the left to start.</p>;

  return (
    <div className="workspaces">
      {groups.map(({ workspace, members }) => {
        const projects = members.map((member) => member.project);
        const projectIds = new Set(projects.map((project) => project.id));
        const status = workspace ? contextStatus[workspace.id] : undefined;
        const activeCount = runs.filter((run) => projectIds.has(run.projectId) && (run.status === "running" || run.status === "queued")).length;
        return (
          <section className="workspace" key={workspace?.id ?? "ungrouped"} data-testid="workspace-section">
            <header className="workspace-head">
              <div className="workspace-title">
                <h2>{workspace?.name ?? "Not in a workspace"}</h2>
                <span className="muted">
                  {projects.length} repo{projects.length === 1 ? "" : "s"} · {activeCount} active agent{activeCount === 1 ? "" : "s"}
                  {workspace && ` · ${workspace.rootPath}`}
                </span>
              </div>
              {workspace && (
                <div className="workspace-tools">
                  <span className={status?.hasContent ? "context-ok" : "context-missing"} data-testid="context-status">
                    {status?.hasContent ? "AGENTS.md ready" : "AGENTS.md missing"}
                  </span>
                  <button type="button" data-testid="edit-context-button" onClick={() => onEditContext(workspace.id)}>
                    {status?.hasContent ? "Edit AGENTS.md" : "Write AGENTS.md"}
                  </button>
                </div>
              )}
            </header>
            {workspace && (
              <div className="roles">
                {members.map(({ project, role }) => (
                  <span className="role-chip" key={project.id}>
                    <b>{role}</b> {project.name}
                  </span>
                ))}
                <AddRepoForm workspace={workspace} candidates={unassignedProjects} onAddRepo={onAddRepo} />
              </div>
            )}
            <RunsTable projects={projects} runs={runs.filter((run) => projects.some((project) => project.id === run.projectId))} tasks={tasks} agents={agents} selectedRunId={selectedRunId} now={now} onSelectRun={onSelectRun} />
          </section>
        );
      })}
    </div>
  );
}
