import type { PersonTodoKind, ProofCheck, Task } from "@agent-fleet/shared";
import { personTodosOfKind, personTodoText, userTestOf } from "@agent-fleet/shared";
import { criteriaViewOf, type CriterionMark, type CriterionRow } from "../../task-detail-model";
import { InlineMarkdown, Markdown } from "../Markdown";
import { FullTextWhenShortened, PlainText, TextWithShortFileNames } from "./PlainText";

type Images = Readonly<Record<string, string>>;

const MARK_LABELS: Record<CriterionMark, string> = { met: "✓ Đạt", "not-met": "✕ Chưa đạt", unchecked: "○ Chưa kiểm" };
const CHECK_LABELS: Record<ProofCheck["strength"], string> = {
  rerun: "Agent Fleet chạy lại: đạt",
  weak: "Agent Fleet không chạy lại được, cần người xem",
  failed: "Agent Fleet chạy lại: lỗi",
};

function RerunResult({ check }: { check: ProofCheck }) {
  return (
    <div data-testid="criterion-rerun">
      <strong>{CHECK_LABELS[check.strength]}</strong>
      {check.command && <code className="block-code">{check.command}</code>}
      {check.detail && <p>{check.detail}</p>}
    </div>
  );
}

function CriterionItem({ row, images }: { row: CriterionRow; images: Images }) {
  return (
    <li>
      <details className="criterion" data-testid="criterion" data-mark={row.mark}>
        <summary>
          <span className={`criterion-mark mark-${row.mark}`}>{MARK_LABELS[row.mark]}</span>
          <span className="criterion-outcome">
            <TextWithShortFileNames text={row.outcome} />
          </span>
        </summary>
        <div className="criterion-body" data-testid="criterion-body">
          <p>
            <InlineMarkdown text={row.outcome} />
          </p>
          <p>
            <strong>Cách chứng minh:</strong> {row.proof ? <InlineMarkdown text={row.proof} /> : row.isManual ? "kiểm tay" : "tiêu chí không ghi"}
            {row.proof && row.isManual && " (kiểm tay)"}
          </p>
          <strong>Bằng chứng:</strong>
          {row.evidence ? <Markdown text={row.evidence} testId="task-criteria-proof" images={images} /> : <p className="muted">Chưa có bằng chứng</p>}
          {row.check && <RerunResult check={row.check} />}
        </div>
      </details>
    </li>
  );
}

const TODO_KINDS: ReadonlyArray<[PersonTodoKind, string, string]> = [
  ["before-merge", "Cần người làm trước khi merge", "(agent không làm được trên máy này; pull request chờ tới khi bạn xác nhận)"],
  ["after-merge", "Làm sau khi merge", "(không chặn merge)"],
  ["note", "Ghi chú của agent", "(chỉ để biết)"],
];

function PersonTodos({ todos }: { todos: readonly string[] }) {
  if (todos.length === 0) return null;
  return (
    <div data-testid="task-person-todos">
      {TODO_KINDS.map(([kind, title, hint]) => (
        <PersonTodoGroup key={kind} title={title} hint={hint} todos={personTodosOfKind(todos, kind).map(personTodoText)} />
      ))}
    </div>
  );
}

function PersonTodoGroup({ title, hint, todos }: { title: string; hint: string; todos: readonly string[] }) {
  if (todos.length === 0) return null;
  return (
    <>
      <strong>{title}</strong> <span className="muted">{hint}</span>
      <ul>
        {todos.map((todo) => (
          <li key={todo}>
            <PlainText text={todo} />
            <FullTextWhenShortened text={todo} />
          </li>
        ))}
      </ul>
    </>
  );
}

function describeCheckRun({ verification }: Task): string {
  if (!verification) return "chưa chạy";
  return verification.passed ? "lần chạy gần nhất: đạt" : `lần chạy gần nhất: ${verification.failures.length} lỗi`;
}

function AcceptanceCommands({ task }: { task: Task }) {
  if (task.acceptance.length === 0 && !task.verification) return null;
  const failures = task.verification?.passed ? [] : (task.verification?.failures ?? []);
  return (
    <details className="full-text" data-testid="task-acceptance-commands">
      <summary>
        Lệnh Agent Fleet tự chạy để kiểm ({task.acceptance.length}) — {describeCheckRun(task)}
      </summary>
      <ul>
        {task.acceptance.map((command) => (
          <li key={command} className="mono">
            {command}
          </li>
        ))}
      </ul>
      {failures.length > 0 && <p>Lỗi ở: {failures.join("; ")}</p>}
    </details>
  );
}

export function CriteriaList({ task, review, images }: { task: Task; review: string | null; images: Images }) {
  const { rows, notes } = criteriaViewOf(task, review);
  const userTest = review ? userTestOf(review) : null;
  if (rows.length === 0 && !notes && !userTest && task.acceptance.length === 0 && !task.verification && task.personTodos.length === 0) return null;
  return (
    <section className="detail-block task-criteria" data-testid="task-acceptance">
      <h3>Tiêu chí hoàn thành</h3>
      {rows.length > 0 && (
        <ul className="criteria" data-testid="task-criteria-list">
          {rows.map((row, index) => (
            <CriterionItem key={`${index}-${row.criterion}`} row={row} images={images} />
          ))}
        </ul>
      )}
      {notes && (
        <details className="full-text" data-testid="task-criteria-notes">
          <summary>Ghi chú của người kiểm</summary>
          <Markdown text={notes} images={images} />
        </details>
      )}
      <PersonTodos todos={task.personTodos} />
      {userTest && (
        <details className="full-text" data-testid="task-user-test">
          <summary>
            <strong>Cách người dùng kiểm thử</strong> <span className="muted">(cho người kiểm trên app sau khi deploy)</span>
          </summary>
          <Markdown text={userTest} />
        </details>
      )}
      <AcceptanceCommands task={task} />
    </section>
  );
}
