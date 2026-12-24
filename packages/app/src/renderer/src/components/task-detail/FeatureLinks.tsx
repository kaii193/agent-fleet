import type { Task } from "@agent-fleet/shared";
import { featureProgress, parentOf, subTasksOf } from "../../feature-tasks";
import { TaskStageBadge } from "../TasksView";
import { PlainText } from "./PlainText";

interface FeatureLinksProps {
  task: Task;
  tasks: readonly Task[];
  onSelectTask: (taskId: string) => void;
}

export function FeatureLinks({ task, tasks, onSelectTask }: FeatureLinksProps) {
  const parent = parentOf(task, tasks);
  if (parent) {
    return (
      <p className="feature-link" data-testid="task-parent">
        Part of{" "}
        <button type="button" className="link" onClick={() => onSelectTask(parent.id)}>
          <PlainText text={parent.title} />
        </button>{" "}
        · merges into <code>{parent.integrationBranch}</code>, no pull request of its own
      </p>
    );
  }
  if (!task.integrationBranch) return null;
  const children = subTasksOf(task, tasks);
  const { merged, total } = featureProgress(task, tasks);
  return (
    <section className="feature-parts" data-testid="task-subtasks">
      <h3 className="section-title">
        Feature parts · {merged}/{total} merged into <code>{task.integrationBranch}</code>
      </h3>
      <p className="muted">Each part merges into this branch when its review is clear. When all are merged, this task checks and deep-reviews the whole branch, then opens one pull request.</p>
      <ul className="feature-part-list">
        {children.map((child) => (
          <li key={child.id}>
            <button type="button" className="feature-part" onClick={() => onSelectTask(child.id)}>
              <TaskStageBadge stage={child.stage} />
              <span className="clamp-1">
                <PlainText text={child.title} />
              </span>
              {child.landings[0] && <code className="muted clamp-1">{child.landings[0].branch}</code>}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
