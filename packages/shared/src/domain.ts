export type RunStatus = "queued" | "running" | "succeeded" | "failed" | "stopped" | "interrupted";

export interface Project {
  id: string;
  name: string;
  repoPath: string;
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
}
