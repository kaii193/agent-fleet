import { useState, type FormEvent } from "react";
import type { IssueSource, Project, Workflow } from "@agent-fleet/shared";

export interface IssueSourceValues {
  projectId: string;
  label: string;
  workflowId: string;
  isEnabled: boolean;
}

interface IssueSourceFormProps {
  project: Project;
  source: IssueSource | null;
  workflows: readonly Workflow[];
  onSubmit: (values: IssueSourceValues) => Promise<boolean>;
  onCheckNow: (projectId: string) => Promise<boolean>;
  onDelete: (projectId: string) => Promise<boolean>;
}

export function IssueSourceForm({ project, source, workflows, onSubmit, onCheckNow, onDelete }: IssueSourceFormProps) {
  const [label, setLabel] = useState(source?.label ?? "agent-fleet");
  const [workflowId, setWorkflowId] = useState(source?.workflowId ?? workflows[0]?.id ?? "");
  const [isEnabled, setIsEnabled] = useState(source?.isEnabled ?? true);
  const [isBusy, setIsBusy] = useState(false);

  const run = async (action: () => Promise<boolean>) => {
    setIsBusy(true);
    await action();
    setIsBusy(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(() => onSubmit({ projectId: project.id, label, workflowId, isEnabled }));
  };

  return (
    <form className="new-run" onSubmit={submit} data-testid="issue-source-form">
      <p className="muted">
        Every open issue in {project.name} with this label becomes one task. Agent Fleet only reads GitHub (through your <code>gh</code> login); it never comments,
        relabels or closes issues. Adding a label needs write access to the repository, so the label decides who can hand work to the agents.
      </p>
      <label htmlFor="issue-label">Label</label>
      <input id="issue-label" data-testid="issue-label-input" value={label} onChange={(event) => setLabel(event.target.value)} />
      <label htmlFor="issue-workflow">Workflow for these tasks</label>
      <select id="issue-workflow" value={workflowId} onChange={(event) => setWorkflowId(event.target.value)}>
        {workflows.map((workflow) => (
          <option key={workflow.id} value={workflow.id}>
            {workflow.name}
          </option>
        ))}
      </select>
      <label className="inline">
        <input type="checkbox" checked={isEnabled} onChange={(event) => setIsEnabled(event.target.checked)} />
        Check for new issues automatically
      </label>
      {source && (
        <p className="muted" data-testid="issue-source-status">
          {source.lastPolledAt ? `Last checked ${new Date(source.lastPolledAt).toLocaleString()}` : "Not checked yet"} · {source.importedCount} task(s) created
          {source.lastError && <span className="failure"> · {source.lastError}</span>}
        </p>
      )}
      <div className="modal-actions">
        {source && (
          <button type="button" className="ghost danger" disabled={isBusy} onClick={() => void run(() => onDelete(project.id))}>
            Stop reading issues
          </button>
        )}
        {source && (
          <button type="button" data-testid="issue-check-now" disabled={isBusy} onClick={() => void run(() => onCheckNow(project.id))}>
            Check now
          </button>
        )}
        <button className="primary" type="submit" data-testid="save-issue-source" disabled={isBusy || !label.trim() || !workflowId}>
          Save
        </button>
      </div>
    </form>
  );
}
