import type { Run, Task, TaskDecision } from "@agent-fleet/shared";
import { describeResumes } from "../../format";
import { StatusBadge } from "../StatusBadge";
import { DetailSection } from "./DetailSection";

const DECIDER_LABELS: Record<TaskDecision["by"], string> = { person: "You", evaluator: "Reviewer", planner: "Planner", "rescue-worker": "Task Rescue Worker" };

function describeGoal(run: Run): string {
  if (run.goalOutcome === "met") return `goal met · ${run.goalFeedbackCount} retries`;
  if (run.goalOutcome === "not-met") return `goal not met · ${run.goalFeedbackCount} checks`;
  return `goal loop · ${run.goalFeedbackCount} checks so far`;
}

export function Decisions({ decisions }: { decisions: readonly TaskDecision[] }) {
  if (decisions.length === 0) return null;
  return (
    <DetailSection title="Decisions" count={decisions.length} testId="task-decisions">
      <ul>
        {decisions.map((decision) => (
          <li key={`${decision.at}-${decision.note}`}>
            {DECIDER_LABELS[decision.by]}: {decision.reason ?? decision.note}
            {decision.reason && <span className="muted"> ({decision.note})</span>}
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

interface AgentsProps {
  runs: readonly Run[];
  projectName: (projectId: string) => string;
  onSelectRun: (runId: string) => void;
}

export function Agents({ runs, projectName, onSelectRun }: AgentsProps) {
  if (runs.length === 0) return null;
  const now = new Date();
  return (
    <DetailSection title="Agents on this task" count={runs.length} testId="task-agents">
      <ul className="task-runs">
        {runs.map((run) => (
          <li key={run.id}>
            <button type="button" className="task-run" data-testid="task-run" onClick={() => onSelectRun(run.id)}>
              <span className="role-tag">{run.role}</span>
              <span>{projectName(run.projectId)}</span>
              <StatusBadge status={run.status} />
              {run.goalRounds !== null && <span className={`chip goal-${run.goalOutcome ?? "running"}`}>{describeGoal(run)}</span>}
              <span className="muted clamp-2">{run.mergeNote ?? (run.status === "interrupted" ? run.failureReason : null) ?? run.lastActivity ?? ""}</span>
              {describeResumes(run, now) && (
                <span className="task-run-resumed" data-testid="task-run-resumed">
                  ↻ {describeResumes(run, now)}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}

export function Landings({ landings, projectName }: { landings: Task["landings"]; projectName: (projectId: string) => string }) {
  if (landings.length === 0) return null;
  return (
    <DetailSection title="Landing" count={landings.length} testId="task-landing-section">
      <ul className="task-runs" data-testid="task-landings">
        {landings.map((landing) => (
          <li key={landing.projectId}>
            {projectName(landing.projectId)} · <code>{landing.branch}</code> · {landing.state}
            {landing.autoMerge && " · auto-merge on"}
            {landing.prUrl && (
              <>
                {" · "}
                <a href={landing.prUrl} target="_blank" rel="noreferrer">
                  PR
                </a>
              </>
            )}
            {landing.note && <span className="muted"> · {landing.note}</span>}
          </li>
        ))}
      </ul>
    </DetailSection>
  );
}
