import { join } from "node:path";
import type { Workspace, WorkspaceRepo } from "@agent-fleet/shared";

export const WORKSPACE_CONTEXT_FILE_NAME = "AGENTS.md";

export class WorkspaceError extends Error {
  override name = "WorkspaceError";
}

export function workspaceContextPath(workspace: Workspace): string {
  return workspace.contextPath ?? join(workspace.rootPath, WORKSPACE_CONTEXT_FILE_NAME);
}

export function findWorkspaceOfProject(workspaces: readonly Workspace[], projectId: string): Workspace | null {
  return workspaces.find((workspace) => workspace.repos.some((repo) => repo.projectId === projectId)) ?? null;
}

export function buildWorkspace(id: string, name: string, rootPath: string, existing: readonly Workspace[]): Workspace {
  const trimmedName = name.trim();
  if (!trimmedName) throw new WorkspaceError("Workspace name is required");
  if (existing.some((workspace) => workspace.name.toLowerCase() === trimmedName.toLowerCase())) {
    throw new WorkspaceError(`A workspace named "${trimmedName}" already exists`);
  }
  return { id, name: trimmedName, rootPath, repos: [], sharedSkills: [], contextPath: null, claudeMdExcludes: [] };
}

export function addRepoToWorkspace(workspaces: readonly Workspace[], workspaceId: string, repo: WorkspaceRepo): Workspace[] {
  const target = workspaces.find((workspace) => workspace.id === workspaceId);
  if (!target) throw new WorkspaceError(`Workspace ${workspaceId} does not exist`);

  const role = repo.role.trim();
  if (!role) throw new WorkspaceError("A role is required for a repository in a workspace");

  const currentHome = findWorkspaceOfProject(workspaces, repo.projectId);
  if (currentHome) throw new WorkspaceError(`That project already belongs to workspace "${currentHome.name}"`);

  if (target.repos.some((existing) => existing.role.toLowerCase() === role.toLowerCase())) {
    throw new WorkspaceError(`Workspace "${target.name}" already has a repository with role "${role}"`);
  }

  const updated: Workspace = { ...target, repos: [...target.repos, { projectId: repo.projectId, role, hint: repo.hint.trim() }] };
  return workspaces.map((workspace) => (workspace.id === workspaceId ? updated : workspace));
}
