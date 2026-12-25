import type { Task, TaskClosure } from "@agent-fleet/shared";
import { describeClosure } from "@agent-fleet/shared";
import { TaskStageBadge } from "../TasksView";
import { FullTextWhenShortened, PlainText, TextWithShortFileNames } from "./PlainText";

interface TaskHeaderProps {
  task: Task;
  repositoryName: string;
  endReason: string | null;
  onClose: () => void;
}

function ClosureLine({ closure }: { closure: TaskClosure }) {
  const { reference } = closure;
  return (
    <p className="task-end-reason" data-testid="task-closure">
      {describeClosure(closure)}{" "}
      {reference.kind === "pull-request" && (
        <a href={reference.url} target="_blank" rel="noreferrer">
          Open the pull request
        </a>
      )}{" "}
      <span className="muted">{new Date(closure.at).toLocaleString()}</span>
    </p>
  );
}

function EndReason({ task, endReason }: Pick<TaskHeaderProps, "task" | "endReason">) {
  if (task.stage === "not-needed" && task.closure) return <ClosureLine closure={task.closure} />;
  if (!endReason) return null;
  return (
    <p className="task-end-reason" data-testid="task-end-reason">
      {task.stage === "failed" ? <TextWithShortFileNames text={endReason} /> : <PlainText text={endReason} />}
    </p>
  );
}

export function TaskHeader({ task, repositoryName, endReason, onClose }: TaskHeaderProps) {
  return (
    <header className="task-modal-head">
      <div className="drawer-top">
        <span className="task-head-facts">
          <TaskStageBadge stage={task.stage} />
          <span className="muted" data-testid="task-repository">
            {repositoryName}
          </span>
        </span>
        <button type="button" className="ghost" onClick={onClose}>
          Close
        </button>
      </div>
      <h2 className="task-title">
        <PlainText text={task.title} />
      </h2>
      <FullTextWhenShortened text={task.title} />
      <EndReason task={task} endReason={endReason} />
    </header>
  );
}
