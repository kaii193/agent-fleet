export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "stopped" | "interrupted";

export type RunMergeState = "waiting" | "resolving" | "merged" | "needs-you";

export interface Project {
  id: string;
  name: string;
  repoPath: string;
}

export interface WorkspaceRepo {
  projectId: string;
  role: string;
  hint: string;
}

export interface Workspace {
  id: string;
  name: string;
  rootPath: string;
  repos: WorkspaceRepo[];
}

export interface Run {
  id: string;
  projectId: string;
  prompt: string;
  worktreeName: string;
  status: RunStatus;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  sessionId: string | null;
  worktreePath: string | null;
  baseCommit: string | null;
  totalCostUsd: number | null;
  permissionDenialCount: number;
  failureReason: string | null;
  lastActivity: string | null;
  mergedInto: string | null;
  mergeState: RunMergeState | null;
  mergeNote: string | null;
  resolvesRunId: string | null;
}
