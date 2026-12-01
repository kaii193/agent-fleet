import { useState, type FormEvent } from "react";
import type { Run } from "@agent-fleet/shared";
import type { BoardFilter } from "../app-state";
import { countRunsByStatus, type WorkspaceGroup } from "../console-model";
import { ClaudeMark } from "./ActiveAgents";
import { Logo } from "./Logo";

interface WorkspaceRailProps {
  groups: readonly WorkspaceGroup[];
  runs: readonly Run[];
  filter: BoardFilter;
  onFilterChange: (filter: BoardFilter) => void;
  onAddProject: (repoPath: string) => Promise<void>;
  onCreateWorkspace: (name: string, rootPath: string) => Promise<void>;
}

const MAX_AGENT_MARKS = 3;
const COLLAPSED_KEY = "agent-fleet.collapsed-workspaces";

function readCollapsed(): Set<string> {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) ?? "[]");
    return new Set(Array.isArray(saved) ? saved.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set();
  }
}

function saveCollapsed(collapsed: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    // Remembering which workspaces are collapsed is a convenience: without storage they simply start expanded.
    return;
  }
}

function RunPips({ runs }: { runs: readonly Run[] }) {
  const counts = countRunsByStatus(runs);
  const quickRunCounts = countRunsByStatus(runs.filter((run) => run.taskId === null));
  const needsAttention = quickRunCounts.failed + quickRunCounts.interrupted;
  return (
    <span className="pips">
      {counts.running > 0 && (
        <span className="pip-agents" title={`${counts.running} agent(s) working now`} data-testid="rail-running">
          {Array.from({ length: Math.min(counts.running, MAX_AGENT_MARKS) }, (_, index) => (
            <ClaudeMark key={index} size={12} />
          ))}
        </span>
      )}
      {counts.queued > 0 && <span className="pip-dot pip-dot-queued" title={`${counts.queued} run(s) waiting for a slot`} />}
      {needsAttention > 0 && <span className="pip-dot pip-dot-failed" title={`${needsAttention} run(s) failed or were interrupted`} />}
    </span>
  );
}

function isSameFilter(left: BoardFilter, right: BoardFilter): boolean {
  if (left.kind === "all" || right.kind === "all") return left.kind === right.kind;
  return left.kind === right.kind && left.id === right.id;
}

export function WorkspaceRail({ groups, runs, filter, onFilterChange, onAddProject, onCreateWorkspace }: WorkspaceRailProps) {
  const [repoPath, setRepoPath] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceFolder, setWorkspaceFolder] = useState("");
  const [isAddingProject, setIsAddingProject] = useState(false);
  const [isCreatingWorkspace, setIsCreatingWorkspace] = useState(false);
  const [openForm, setOpenForm] = useState<"workspace" | "project" | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(readCollapsed);
  const toggleCollapsed = (workspaceId: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(workspaceId)) next.delete(workspaceId);
      else next.add(workspaceId);
      saveCollapsed(next);
      return next;
    });
  const toggleForm = (form: "workspace" | "project") => setOpenForm((current) => (current === form ? null : form));

  const itemClass = (target: BoardFilter, base: string) => (isSameFilter(filter, target) ? `${base} on` : base);
  const runsOf = (projectIds: readonly string[]) => runs.filter((run) => projectIds.includes(run.projectId));

  const submitProject = async (event: FormEvent) => {
    event.preventDefault();
    setIsAddingProject(true);
    try {
      await onAddProject(repoPath);
      setRepoPath("");
      setOpenForm(null);
    } finally {
      setIsAddingProject(false);
    }
  };

  const submitWorkspace = async (event: FormEvent) => {
    event.preventDefault();
    setIsCreatingWorkspace(true);
    try {
      await onCreateWorkspace(workspaceName, workspaceFolder);
      setWorkspaceName("");
      setWorkspaceFolder("");
      setOpenForm(null);
    } finally {
      setIsCreatingWorkspace(false);
    }
  };

  return (
    <nav className="rail">
      <div className="brand">
        <Logo />
        <span>Agent Fleet</span>
      </div>
      <button type="button" className={itemClass({ kind: "all" }, "rail-item")} onClick={() => onFilterChange({ kind: "all" })}>
        <span>All Workspaces</span>
      </button>
      {groups.map(({ workspace, members }) => {
        const memberIds = members.map((member) => member.project.id);
        const isCollapsed = workspace !== null && collapsed.has(workspace.id);
        return (
          <div className="rail-group" key={workspace?.id ?? "ungrouped"}>
            {workspace ? (
              <div className="rail-group-row">
                <button
                  type="button"
                  className="rail-toggle"
                  data-testid="workspace-toggle"
                  aria-expanded={!isCollapsed}
                  aria-label={isCollapsed ? `Expand ${workspace.name}` : `Collapse ${workspace.name}`}
                  onClick={() => toggleCollapsed(workspace.id)}
                >
                  {isCollapsed ? "▸" : "▾"}
                </button>
                <button
                  type="button"
                  data-testid="workspace-item"
                  className={itemClass({ kind: "workspace", id: workspace.id }, "rail-group-head")}
                  onClick={() => onFilterChange({ kind: "workspace", id: workspace.id })}
                >
                  <span>{workspace.name}</span>
                  {isCollapsed && <RunPips runs={runsOf(memberIds)} />}
                </button>
              </div>
            ) : (
              <div className="rail-group-head static">Not in a workspace</div>
            )}
            {!isCollapsed && members.map(({ project, role }) => (
              <button
                type="button"
                key={project.id}
                data-testid="project-item"
                title={project.repoPath}
                className={itemClass({ kind: "project", id: project.id }, "rail-item nested")}
                onClick={() => onFilterChange({ kind: "project", id: project.id })}
              >
                <span className="rail-name">
                  {project.name}
                  {role && <em className="role-tag">{role}</em>}
                </span>
                <RunPips runs={runsOf([project.id])} />
              </button>
            ))}
          </div>
        );
      })}
      <div className="rail-forms">
        <div className="rail-add">
          <button type="button" data-testid="open-create-workspace" className={openForm === "workspace" ? "on" : undefined} onClick={() => toggleForm("workspace")}>
            + Workspace
          </button>
          <button type="button" data-testid="open-add-project" className={openForm === "project" ? "on" : undefined} onClick={() => toggleForm("project")}>
            + Repository
          </button>
        </div>
        {openForm === "workspace" && (
          <form className="rail-form" onSubmit={submitWorkspace}>
            <input autoFocus data-testid="workspace-name-input" aria-label="Workspace name" placeholder="Name, e.g. GoFind" value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} />
            <input data-testid="workspace-folder-input" aria-label="Workspace folder" placeholder="Folder, e.g. C:\GoFind\Projects" value={workspaceFolder} onChange={(event) => setWorkspaceFolder(event.target.value)} />
            <button className="primary" data-testid="create-workspace-button" type="submit" disabled={isCreatingWorkspace || !workspaceName.trim() || !workspaceFolder.trim()}>
              Create
            </button>
          </form>
        )}
        {openForm === "project" && (
          <form className="rail-form" onSubmit={submitProject}>
            <input autoFocus data-testid="repo-path-input" aria-label="Repository path" placeholder="C:\path\to\git\repo" value={repoPath} onChange={(event) => setRepoPath(event.target.value)} />
            <button className="primary" data-testid="add-project-button" type="submit" disabled={isAddingProject || !repoPath.trim()}>
              Add
            </button>
          </form>
        )}
      </div>
    </nav>
  );
}
