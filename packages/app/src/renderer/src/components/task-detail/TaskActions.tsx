import { useState } from "react";
import type { Task } from "@agent-fleet/shared";
import { canMarkDoneElsewhere } from "@agent-fleet/shared";
import { canReopen, DELETABLE_STAGES, DONE_ELSEWHERE_LABEL } from "../../task-menu";
import { StageControls, type RunAction, type StageControlsProps } from "./StageControls";

interface TaskActionsProps extends StageControlsProps {
  areStageControlsElsewhere: boolean;
  onReopen: (taskId: string, note: string) => Promise<void>;
  onHold: (taskId: string) => Promise<void>;
  onArchive: (taskId: string) => Promise<void>;
  onUnarchive: (taskId: string) => Promise<void>;
  onMarkDoneElsewhere: (taskId: string) => void;
  onDelete: (taskId: string) => Promise<void>;
}

interface ReopenControlsProps {
  task: Task;
  isBusy: boolean;
  act: RunAction;
  onReopen: (taskId: string, note: string) => Promise<void>;
}

function ReopenControls({ task, isBusy, act, onReopen }: ReopenControlsProps) {
  const [note, setNote] = useState("");
  const reopen = async () => {
    await onReopen(task.id, note);
    setNote("");
  };
  return (
    <div className="task-control" data-testid="task-reopen">
      <p className="muted">Not really done? Say what is still missing. The developer goes on from the pull request's branch, the work is reviewed again, and the same pull request is updated.</p>
      <textarea data-testid="task-reopen-input" rows={3} placeholder="What is still not done?" value={note} onChange={(event) => setNote(event.target.value)} />
      <button type="button" data-testid="reopen-task-button" disabled={isBusy || !note.trim()} onClick={() => act(reopen)}>
        Reopen
      </button>
    </div>
  );
}

export function TaskActions({ areStageControlsElsewhere, onReopen, onHold, onArchive, onUnarchive, onMarkDoneElsewhere, onDelete, ...controls }: TaskActionsProps) {
  const { task, isBusy, act } = controls;
  const isDone = task.stage === "done";
  const hasActions = DELETABLE_STAGES.has(task.stage) || canMarkDoneElsewhere(task.stage);
  if (!hasActions) return null;
  return (
    <section className="detail-block task-actions" data-testid="task-actions">
      {!areStageControlsElsewhere && <StageControls {...controls} />}
      {task.stage === "backlog" && <p className="muted">Queued: the supervisor picks it up when a slot is free{task.dependencyWait ? (task.dependencyWait.merge.length > 0 ? " and the tasks it waits for are merged" : " and the tasks it waits for are finished") : ""}.</p>}
      {canReopen(task) && <ReopenControls task={task} isBusy={isBusy} act={act} onReopen={onReopen} />}
      <div className="actions">
        {task.stage === "backlog" && (
          <button type="button" data-testid="hold-task-button" disabled={isBusy} onClick={() => act(() => onHold(task.id))}>
            Put on hold
          </button>
        )}
        {isDone && task.archivedAt && (
          <button type="button" data-testid="unarchive-task-button" disabled={isBusy} onClick={() => act(() => onUnarchive(task.id))}>
            Unarchive
          </button>
        )}
        {isDone && !task.archivedAt && (
          <button type="button" data-testid="archive-task-button" disabled={isBusy} onClick={() => act(() => onArchive(task.id))} title="Move it to the Archived group now">
            Archive
          </button>
        )}
        {canMarkDoneElsewhere(task.stage) && (
          <button type="button" data-testid="done-elsewhere-button" disabled={isBusy} onClick={() => onMarkDoneElsewhere(task.id)} title="Close it and record the commit or the pull request that did the work">
            {DONE_ELSEWHERE_LABEL}
          </button>
        )}
        {DELETABLE_STAGES.has(task.stage) && (
          <button type="button" className="danger" data-testid="delete-task-button" disabled={isBusy} onClick={() => act(() => onDelete(task.id))}>
            Delete task
          </button>
        )}
      </div>
    </section>
  );
}
