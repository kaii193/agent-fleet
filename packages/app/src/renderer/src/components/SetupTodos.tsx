import { personTodoText } from "@agent-fleet/shared";
import type { SetupTarget } from "../board-pull-requests";

interface SetupTodosProps {
  target: SetupTarget;
  onConfirm: (targets: readonly SetupTarget[]) => void;
}

export function SetupTodos({ target, onConfirm }: SetupTodosProps) {
  return (
    <div className="setup-todos" data-testid="setup-todos">
      <strong>Do this before PR #{target.number} can merge:</strong>
      <ul>
        {target.items.map((item) => (
          <li key={item}>{personTodoText(item)}</li>
        ))}
      </ul>
      <button type="button" className="primary" data-testid="confirm-setup" data-url={target.url} onClick={() => onConfirm([target])}>
        Confirm setup is done
      </button>
    </div>
  );
}
