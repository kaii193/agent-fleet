import type { CardSentences } from "@agent-fleet/shared";

const WHAT_LABEL = "Chuyện gì";
const TODO_LABEL = "Bạn cần làm";

export function NeedsYouSentences({ what, todo }: CardSentences) {
  return (
    <span className="task-card-note needs-you-sentences" data-testid="task-status-line" title={`${WHAT_LABEL}: ${what}\n${TODO_LABEL}: ${todo}`}>
      <span data-testid="card-what">
        <span className="visually-hidden">{WHAT_LABEL}: </span>
        {what}
      </span>{" "}
      <span className="card-todo" data-testid="card-todo">
        <span className="visually-hidden">{TODO_LABEL}: </span>
        <span aria-hidden="true">→ </span>
        {todo}
      </span>
    </span>
  );
}
