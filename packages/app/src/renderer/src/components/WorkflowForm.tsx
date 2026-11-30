import { useState, type FormEvent } from "react";
import type { AgentProfile, AgentRole, Workflow, WorkflowStep } from "@agent-fleet/shared";

export interface WorkflowFormValues {
  name: string;
  steps: WorkflowStep[];
}

interface WorkflowFormProps {
  workflow: Workflow | null;
  agents: readonly AgentProfile[];
  onSubmit: (values: WorkflowFormValues) => Promise<boolean>;
  onDelete?: ((workflowId: string) => Promise<boolean>) | undefined;
}

interface StepDraft {
  isIncluded: boolean;
  agentId: string;
  waitForApproval: boolean;
}

const STEP_ROLES: readonly AgentRole[] = ["plan", "dev", "review"];

const STEP_TEXT: Record<AgentRole, { title: string; detail: string; approval: string }> = {
  plan: { title: "Plan", detail: "Writes the plan and the order the repositories change in.", approval: "Wait for me to approve the plan" },
  dev: { title: "Develop", detail: "One agent per repository, in the planned order (or the main repository if there is no plan).", approval: "Wait for me before reviewing" },
  review: { title: "Review", detail: "Reviews every diff. A blocking verdict always waits for you.", approval: "Always wait for me before gathering" },
};

function initialDrafts(workflow: Workflow | null, agents: readonly AgentProfile[]): Record<AgentRole, StepDraft> {
  const draftFor = (role: AgentRole): StepDraft => {
    const step = workflow?.steps.find((candidate) => candidate.role === role);
    const fallbackAgent = agents.find((agent) => agent.role === role)?.id ?? "";
    return { isIncluded: workflow ? Boolean(step) : true, agentId: step?.agentId ?? fallbackAgent, waitForApproval: step?.waitForApproval ?? role === "plan" };
  };
  return { plan: draftFor("plan"), dev: draftFor("dev"), review: draftFor("review") };
}

export function WorkflowForm({ workflow, agents, onSubmit, onDelete }: WorkflowFormProps) {
  const [name, setName] = useState(workflow?.name ?? "");
  const [drafts, setDrafts] = useState(() => initialDrafts(workflow, agents));
  const [isSubmitting, setIsSubmitting] = useState(false);

  const changeStep = (role: AgentRole, patch: Partial<StepDraft>) => setDrafts((current) => ({ ...current, [role]: { ...current[role], ...patch } }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);
    const steps = STEP_ROLES.filter((role) => drafts[role].isIncluded).map((role) => ({ role, agentId: drafts[role].agentId, waitForApproval: drafts[role].waitForApproval }));
    await onSubmit({ name, steps });
    setIsSubmitting(false);
  };

  return (
    <form className="new-run" onSubmit={submit} data-testid="workflow-form">
      <label htmlFor="workflow-name">Name</label>
      <input id="workflow-name" data-testid="workflow-name-input" autoFocus placeholder="e.g. Quick fix: develop and review" value={name} onChange={(event) => setName(event.target.value)} />
      <div className="step-editor">
        {STEP_ROLES.map((role) => {
          const draft = drafts[role];
          const candidates = agents.filter((agent) => agent.role === role);
          return (
            <fieldset key={role} className={draft.isIncluded ? "step-draft on" : "step-draft"}>
              <label className="step-toggle">
                <input type="checkbox" data-testid={`step-${role}-toggle`} checked={draft.isIncluded} onChange={(event) => changeStep(role, { isIncluded: event.target.checked })} />
                <span className={`role-tag role-${role}`}>{STEP_TEXT[role].title}</span>
                <span className="muted">{STEP_TEXT[role].detail}</span>
              </label>
              {draft.isIncluded && (
                <div className="step-options">
                  <select value={draft.agentId} data-testid={`step-${role}-agent`} onChange={(event) => changeStep(role, { agentId: event.target.value })}>
                    {candidates.length === 0 && <option value="">No {STEP_TEXT[role].title} agent yet</option>}
                    {candidates.map((agent) => (
                      <option key={agent.id} value={agent.id}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                  <label className="inline">
                    <input type="checkbox" checked={draft.waitForApproval} onChange={(event) => changeStep(role, { waitForApproval: event.target.checked })} />
                    {STEP_TEXT[role].approval}
                  </label>
                </div>
              )}
            </fieldset>
          );
        })}
        <p className="muted">After the last step, every developer's work is gathered into a fleet/ branch.</p>
      </div>
      <div className="modal-actions">
        {workflow && onDelete && (
          <button type="button" className="ghost danger" data-testid="delete-workflow-button" onClick={() => onDelete(workflow.id)}>
            Delete workflow
          </button>
        )}
        <button className="primary" type="submit" data-testid="save-workflow-button" disabled={isSubmitting || !name.trim()}>
          Save workflow
        </button>
      </div>
    </form>
  );
}
