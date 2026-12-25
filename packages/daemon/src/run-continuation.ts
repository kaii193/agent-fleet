import type { Run } from "@agent-fleet/shared";
import { GOAL_CONDITION_LIMIT } from "./goal-text.ts";

export const MAX_RESUMES = 3;

const GOAL_COMMAND = "/goal ";

export const RESUME_NOTE =
  "Agent Fleet stopped and cut you off; this is the same session in the same worktree. First look at the current state of the worktree: your last command may have run only partly, so check its effect before you repeat it. Servers and background commands you had started are stopped. Then continue the task from where you were.";

export const KEPT_WORK_NOTE =
  "An earlier session of this step was cut off when Agent Fleet stopped. What it had already written is still in this worktree, unfinished: check its state first and build on it instead of starting over.";

const RESTORED_WORK_NOTE =
  "The worktree of this step was lost. This is a new one holding the code of the last finished round; anything done after that round is gone, so do it again.";

const LOST_WORK_NOTE = "The worktree of this step was lost. This is a new one without any of the earlier work, so start from what you find here, whatever is said above about earlier work.";

const CONTINUATION_NOTES = [KEPT_WORK_NOTE, RESTORED_WORK_NOTE, LOST_WORK_NOTE];

export interface ResumePrompt {
  text: string;
  sendsGoal: boolean;
}

export function resumeBlocker(run: Run, isWorktreePresent: boolean): string | null {
  if (!isWorktreePresent) return "its worktree is gone";
  if (!run.sessionId) return "it has no session";
  if ((run.resumedAt?.length ?? 0) >= MAX_RESUMES) return `it was already resumed ${MAX_RESUMES} times`;
  return null;
}

export function resumePromptOf(prompt: string): ResumePrompt {
  if (!prompt.startsWith(GOAL_COMMAND)) return { text: RESUME_NOTE, sendsGoal: false };
  const condition = `${prompt.slice(GOAL_COMMAND.length)} (${RESUME_NOTE})`;
  if (condition.length > GOAL_CONDITION_LIMIT) return { text: RESUME_NOTE, sendsGoal: false };
  return { text: `${GOAL_COMMAND}${condition}`, sendsGoal: true };
}

export function remainingGoalRounds(run: Run): number | null {
  return run.goalRounds === null ? null : Math.max(1, run.goalRounds - run.goalFeedbackCount);
}

export function downtimeMs(run: Run, now: Date): number {
  return run.finishedAt ? Math.max(0, now.getTime() - Date.parse(run.finishedAt)) : 0;
}

export function activeMsOf(run: Run, until: Date): number {
  if (!run.startedAt) return 0;
  return Math.max(0, until.getTime() - Date.parse(run.startedAt) - (run.sleptMs ?? 0));
}

function withoutContinuationNotes(text: string): string {
  return CONTINUATION_NOTES.reduce((kept, note) => kept.replace(`\n${note}`, ""), text);
}

function hasUntouchedOwnWorktree(run: Run): boolean {
  return !run.pid && !run.sessionId && run.worktreeName === `${run.role}-${run.id}`;
}

export type ReplacementRun = Pick<Run, "id" | "projectId" | "prompt" | "worktreeName" | "createdAt"> & Partial<Run>;

export interface ReplacementOptions {
  id: string;
  createdAt: string;
  isWorktreePresent: boolean;
  lastSnapshot: string | null;
}

export function replacementOf(old: Run, { id, createdAt, isWorktreePresent, lastSnapshot }: ReplacementOptions): ReplacementRun {
  const keepsWorktree = isWorktreePresent && !hasUntouchedOwnWorktree(old);
  const restoreCommit = keepsWorktree || old.role !== "dev" ? null : lastSnapshot;
  const isFirstTry = hasUntouchedOwnWorktree(old) && !restoreCommit;
  const newWorktreeNote = restoreCommit ? RESTORED_WORK_NOTE : LOST_WORK_NOTE;
  const note = keepsWorktree ? KEPT_WORK_NOTE : newWorktreeNote;
  const withNote = (text: string) => (isFirstTry ? withoutContinuationNotes(text) : `${withoutContinuationNotes(text)}\n${note}`);
  const isGoalRun = old.prompt.startsWith(GOAL_COMMAND);
  return {
    id,
    createdAt,
    projectId: old.projectId,
    taskId: old.taskId,
    role: old.role,
    agentId: old.agentId,
    model: old.model ?? null,
    extraDirs: [...old.extraDirs],
    goalRounds: old.goalRounds,
    prompt: isGoalRun ? old.prompt : withNote(old.prompt),
    instructions: isGoalRun ? withNote(old.instructions ?? "") : old.instructions,
    worktreeName: keepsWorktree ? old.worktreeName : `${old.role}-${id}`,
    baseCommit: keepsWorktree || restoreCommit ? old.baseCommit : null,
    restoreCommit,
    replacesRunId: old.id,
  };
}
