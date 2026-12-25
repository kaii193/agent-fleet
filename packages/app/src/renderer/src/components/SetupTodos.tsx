import { isSuspectTodo, personTodoText, suspectSummaryOf } from "@agent-fleet/shared";
import type { SetupTarget } from "../board-pull-requests";

interface SetupTodosProps {
  target: SetupTarget;
  onConfirm: (targets: readonly SetupTarget[]) => void;
}

export function SetupTodos({ target, onConfirm }: SetupTodosProps) {
  const todos = target.items.map(personTodoText);
  const suspects = todos.filter(isSuspectTodo);
  const shown = [...todos.filter((todo) => !isSuspectTodo(todo)), ...(suspects.length > 0 ? [suspectSummaryOf(suspects)] : [])];
  return (
    <div className="setup-todos" data-testid="setup-todos">
      <strong>Do this before PR #{target.number} can merge:</strong>
      <ul>
        {shown.map((todo, index) => (
          <li key={index} data-testid="setup-todo">
            {todo}
          </li>
        ))}
      </ul>
      <button type="button" className="primary" data-testid="confirm-setup" data-url={target.url} onClick={() => onConfirm([target])}>
        Confirm setup is done
      </button>
    </div>
  );
}
