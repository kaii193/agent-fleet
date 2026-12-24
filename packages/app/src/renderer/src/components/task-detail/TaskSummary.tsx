import type { Task } from "@agent-fleet/shared";
import { summaryTextOf } from "../../task-detail-model";
import { TASK_STAGE_LABELS } from "../TasksView";
import { PlainText } from "./PlainText";

export function TaskSummary({ task }: { task: Task }) {
  const summary = summaryTextOf(task);
  return (
    <section className="detail-block" data-testid="task-summary">
      <h3>What this does</h3>
      <p className="task-summary-text">
        <PlainText text={summary ?? `${task.title} · ${TASK_STAGE_LABELS[task.stage]}`} />
      </p>
    </section>
  );
}
