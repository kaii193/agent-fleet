import { useState } from "react";
import type { Task } from "@agent-fleet/shared";
import { handoverGapsShownOf, mustEditBeforeResume } from "@agent-fleet/shared";
import type { TaskEdit } from "../../task-edit";
import { EditTaskForm } from "./EditTaskForm";

export type RunAction = (action: () => Promise<void>) => Promise<void>;

export interface StageControlsProps {
  task: Task;
  isBusy: boolean;
  act: RunAction;
  onApprove: (taskId: string) => Promise<void>;
  onReject: (taskId: string) => Promise<void>;
  onRequestChanges: (taskId: string, note: string) => Promise<void>;
  onResubmit: (taskId: string) => Promise<void>;
  onStart: (taskId: string) => Promise<void>;
  onAnswer: (taskId: string, note: string) => Promise<void>;
  onPass: (taskId: string) => Promise<void>;
  onEdit: (taskId: string, draft: TaskEdit) => Promise<void>;
}

function StartControls({ task, isBusy, act, onStart }: StageControlsProps) {
  return (
    <div className="task-control">
      <p className="muted">On hold: nothing runs until you start it. You can still edit it (for example through Claude: “update_task …”).</p>
      <button type="button" className="primary" data-testid="start-task-button" disabled={isBusy} onClick={() => act(() => onStart(task.id))}>
        Start
      </button>
    </div>
  );
}

function ResubmitControls({ task, isBusy, act, onResubmit }: StageControlsProps) {
  return (
    <div className="task-control">
      <p className="muted">Fix the task (for example through Claude Code: “update_task …”), then send it back to the backlog.</p>
      <button type="button" className="primary" data-testid="resubmit-task-button" disabled={isBusy} onClick={() => act(() => onResubmit(task.id))}>
        Back to backlog
      </button>
    </div>
  );
}

function EditFirstControls({ task, isBusy, act, onEdit }: StageControlsProps) {
  return (
    <div className="task-control" data-testid="edit-before-resume">
      <p>Phải sửa task trước: chạy lại với nội dung cũ sẽ bị từ chối tiếp.</p>
      <EditTaskForm task={task} isBusy={isBusy} act={act} onEdit={onEdit} />
    </div>
  );
}

function StoppedControls({ task, isBusy, act, onStart, onAnswer, onPass, onEdit }: StageControlsProps) {
  const [answer, setAnswer] = useState("");
  const hasSteps = task.steps.length > 0;
  const resume = async () => {
    if (answer.trim()) await onAnswer(task.id, answer);
    else await onStart(task.id);
    setAnswer("");
  };
  return (
    <div className="task-control">
      <p className="muted">
        Stopped. Resume runs the step that stopped again; earlier steps are kept.
        {hasSteps && " Pass marks it Done: the remaining steps are skipped and the pull request is opened with the work as it is; the pull request says that you passed it."}
      </p>
      {hasSteps && (
        <textarea
          data-testid="task-answer-input"
          rows={3}
          placeholder={task.needsPerson ? "Your answer, e.g. which option to take. It overrides the parts of the task it contradicts." : "Optional: a decision for the agents, e.g. which option to take."}
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
        />
      )}
      <div className="actions">
        <button type="button" className="primary" data-testid="resume-task-button" disabled={isBusy} onClick={() => act(resume)}>
          {answer.trim() ? "Answer and resume" : "Resume"}
        </button>
        {hasSteps && (
          <button type="button" data-testid="pass-task-button" disabled={isBusy} onClick={() => act(() => onPass(task.id))}>
            Pass → Done
          </button>
        )}
      </div>
      {handoverGapsShownOf(task).length > 0 && (
        <details>
          <summary>Sửa task</summary>
          <EditTaskForm task={task} isBusy={isBusy} act={act} onEdit={onEdit} />
        </details>
      )}
    </div>
  );
}

function ApprovalControls({ task, isBusy, act, onApprove, onReject, onRequestChanges }: StageControlsProps) {
  const [note, setNote] = useState("");
  const isPlanApproval = task.steps[task.stepIndex]?.role === "plan";
  const requestChanges = async () => {
    await onRequestChanges(task.id, note);
    setNote("");
  };
  return (
    <div className="task-control" data-testid="task-approval">
      <p className="muted">
        {isPlanApproval ? "The plan is ready. Approve it to start development." : "The review is done. Approve to gather the work into a branch, or reject to stop here (the worktrees are kept)."}
      </p>
      <div className="actions">
        <button type="button" className="primary" data-testid="approve-task-button" disabled={isBusy} onClick={() => act(() => onApprove(task.id))}>
          {isPlanApproval ? "Approve plan" : "Approve and gather"}
        </button>
        <button type="button" data-testid="reject-task-button" disabled={isBusy} onClick={() => act(() => onReject(task.id))}>
          Reject
        </button>
      </div>
      {isPlanApproval && (
        <>
          <textarea data-testid="task-changes-input" rows={3} placeholder="What should change in the plan?" value={note} onChange={(event) => setNote(event.target.value)} />
          <button type="button" data-testid="request-changes-button" disabled={isBusy || !note.trim()} onClick={() => act(requestChanges)}>
            Request changes
          </button>
        </>
      )}
    </div>
  );
}

export function StageControls(props: StageControlsProps) {
  switch (props.task.stage) {
    case "on-hold":
      return <StartControls {...props} />;
    case "needs-input":
      return <ResubmitControls {...props} />;
    case "failed":
      return mustEditBeforeResume(props.task) ? <EditFirstControls {...props} /> : <StoppedControls {...props} />;
    case "awaiting-approval":
      return <ApprovalControls {...props} />;
    default:
      return null;
  }
}
