import type { Task } from "@agent-fleet/shared";
import { FullTextWhenShortened, PlainText } from "./PlainText";

export function OpenQuestions({ task }: { task: Task }) {
  const questions = task.questions.filter((question) => question.status === "open");
  if (task.stage === "not-needed" || questions.length === 0) return null;
  return (
    <div className="detail-block" data-testid="task-questions">
      <strong>Questions waiting for you:</strong>
      <ul>
        {questions.map(({ id, question, assumed }) => (
          <li key={id}>
            <PlainText text={question} />{" "}
            <span className="muted">
              (the developer assumed: <PlainText text={assumed} />)
            </span>
            <FullTextWhenShortened text={`${question} (${assumed})`} />
          </li>
        ))}
      </ul>
      <span className="muted">Answer through Claude (answer_task); the task then goes on.</span>
    </div>
  );
}
