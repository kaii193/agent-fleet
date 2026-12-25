import { useState, type FormEvent } from "react";
import { describeClosureReference, isDoneElsewhere, type Task, type TaskClosureReference } from "@agent-fleet/shared";
import { CORRECT_DONE_ELSEWHERE_LABEL } from "../task-menu";

type ReferenceKind = TaskClosureReference["kind"];

export interface DoneElsewhereReference {
  commit: string | null;
  pullRequest: string | null;
}

interface DoneElsewhereFormProps {
  task: Task;
  onSubmit: (reference: DoneElsewhereReference) => Promise<void>;
}

const REFERENCE_FIELDS: Record<ReferenceKind, { label: string; placeholder: string; hint: string }> = {
  commit: { label: "Commit", placeholder: "Mã commit, từ 7 đến 40 ký tự", hint: "Commit phải nằm trên nhánh mà task này đưa việc vào." },
  "pull-request": { label: "Pull request", placeholder: "https://github.com/owner/repository/pull/12", hint: "Pull request phải đã merge, có thể ở repository khác." },
};

export function DoneElsewhereForm({ task, onSubmit }: DoneElsewhereFormProps) {
  const [kind, setKind] = useState<ReferenceKind>("commit");
  const [reference, setReference] = useState("");
  const [isBusy, setIsBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const field = REFERENCE_FIELDS[kind];
  const given = reference.trim();
  const saved = isDoneElsewhere(task) ? task.closure?.reference : undefined;

  const chooseKind = (next: ReferenceKind) => {
    setKind(next);
    setRefusal(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setIsBusy(true);
    setRefusal(null);
    try {
      await onSubmit({ commit: kind === "commit" ? given : null, pullRequest: kind === "pull-request" ? given : null });
    } catch (error) {
      setRefusal(error instanceof Error ? error.message : String(error));
      setIsBusy(false);
    }
  };

  return (
    <form className="new-run" data-testid="done-elsewhere-form" onSubmit={handleSubmit}>
      <strong>{task.title}</strong>
      {saved ? (
        <p className="muted">Đang ghi là xong ở {describeClosureReference(saved)}. Nhập nơi đúng để thay; task sau đang dừng vì nơi cũ thì bấm Resume ở task đó sau khi sửa.</p>
      ) : (
        <p className="muted">Việc này đã làm xong ngoài task. Ghi lại nó xong ở đâu; các task đang chờ nó sẽ chạy tiếp. Không hoàn tác được, nhưng sửa lại được nơi đã xong.</p>
      )}
      <label htmlFor="done-elsewhere-kind">Xong ở đâu</label>
      <select id="done-elsewhere-kind" data-testid="done-elsewhere-kind" value={kind} disabled={isBusy} onChange={(event) => chooseKind(event.target.value as ReferenceKind)}>
        {(Object.keys(REFERENCE_FIELDS) as ReferenceKind[]).map((option) => (
          <option key={option} value={option}>
            {REFERENCE_FIELDS[option].label}
          </option>
        ))}
      </select>
      <label htmlFor="done-elsewhere-reference">{field.label}</label>
      <input id="done-elsewhere-reference" data-testid="done-elsewhere-input" autoFocus placeholder={field.placeholder} value={reference} disabled={isBusy} onChange={(event) => setReference(event.target.value)} />
      <span className="muted">{field.hint}</span>
      {refusal && (
        <p className="failure" role="alert" data-testid="done-elsewhere-error">
          {refusal}
        </p>
      )}
      <div className="modal-actions">
        <button type="submit" className="primary" data-testid="done-elsewhere-submit" disabled={isBusy || !given}>
          {isBusy ? "Đang kiểm tra…" : saved ? CORRECT_DONE_ELSEWHERE_LABEL : "Đánh dấu đã xong"}
        </button>
      </div>
    </form>
  );
}
