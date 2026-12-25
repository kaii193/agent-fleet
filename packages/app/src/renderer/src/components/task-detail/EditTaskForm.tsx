import { useState } from "react";
import type { Task } from "@agent-fleet/shared";
import { draftWithDescription, type TaskEdit } from "../../task-edit";
import type { RunAction } from "./StageControls";

interface EditTaskFormProps {
  task: Task;
  isBusy: boolean;
  act: RunAction;
  onEdit: (taskId: string, draft: TaskEdit) => Promise<void>;
}

const MIN_ROWS = 8;
const MAX_ROWS = 18;

export function EditTaskForm({ task, isBusy, act, onEdit }: EditTaskFormProps) {
  const [description, setDescription] = useState(task.description);
  const rows = Math.min(MAX_ROWS, Math.max(MIN_ROWS, description.split("\n").length + 1));
  const isUnchanged = description.trim() === task.description.trim();
  return (
    <div className="task-control" data-testid="edit-task-form">
      <label htmlFor="edit-task-description">Mô tả và tiêu chí của task</label>
      <textarea id="edit-task-description" data-testid="edit-task-description" rows={rows} value={description} onChange={(event) => setDescription(event.target.value)} />
      <div className="actions">
        <button type="button" className="primary" data-testid="save-task-edit" disabled={isBusy || isUnchanged || !description.trim()} onClick={() => act(() => onEdit(task.id, draftWithDescription(task, description)))}>
          Lưu và kiểm lại
        </button>
      </div>
    </div>
  );
}
