import type { CSSProperties, MouseEvent } from "react";
import type { Task } from "@agent-fleet/shared";
import { describeFeatureStatus, featureHue, featureParts, featureProgress, type FeatureStatus } from "../feature-tasks";
import { FailureBox } from "./TasksView";

interface FeatureStripProps {
  features: readonly Task[];
  tasks: readonly Task[];
  onOpen: (taskId: string) => void;
  onStart: (taskIds: string[]) => void;
  onHold: (taskId: string) => void;
  onPass: (taskId: string) => void;
  onContextMenu: (task: Task, event: MouseEvent) => void;
}

const STATUS_TONE: Record<FeatureStatus["tone"], string> = {
  attention: "feature-status attention",
  active: "feature-status active",
  waiting: "feature-status",
  done: "feature-status done",
};

function FeatureRow({ feature, tasks, onOpen, onStart, onHold, onPass, onContextMenu }: Omit<FeatureStripProps, "features"> & { feature: Task }) {
  const { merged, total } = featureProgress(feature, tasks);
  const parts = featureParts(feature, tasks);
  const status = describeFeatureStatus(feature, tasks);
  const percent = total === 0 ? 0 : Math.round((merged / total) * 100);
  const pullRequest = feature.landings.find((landing) => landing.prUrl);
  return (
    <article className="feature-row" data-testid="feature-row" style={{ "--feature-hue": featureHue(feature.id) } as CSSProperties} onContextMenu={(event) => onContextMenu(feature, event)}>
      <button type="button" className="feature-row-main" onClick={() => onOpen(feature.id)} title="Open the feature and its parts">
        <span className="feature-row-title">
          <span className="feature-kicker">Feature</span>
          <strong className="clamp-1">{feature.title}</strong>
        </span>
        <span className="feature-row-progress">
          <span className="feature-bar" aria-hidden="true">
            <span style={{ width: `${percent}%` }} />
          </span>
          <span className="feature-row-count">
            {merged}/{total} merged
          </span>
        </span>
        <span className="feature-row-meta">
          {feature.stage === "failed" ? (
            <FailureBox task={feature} />
          ) : (
            <span className={STATUS_TONE[status.tone]} data-testid="feature-status">
              {status.text}
            </span>
          )}
          <span className="muted">
            {parts.running} running · {parts.waiting} waiting{parts.held > 0 ? ` · ${parts.held} on hold` : ""}
            {parts.stopped > 0 ? ` · ${parts.stopped} stopped` : ""} · <code>{feature.integrationBranch}</code>
          </span>
        </span>
      </button>
      <span className="feature-row-actions">
        {pullRequest?.prUrl && (
          <a className="button-link" href={pullRequest.prUrl} target="_blank" rel="noreferrer">
            Open PR
          </a>
        )}
        {status.startIds.length > 0 && (
          <button type="button" className="primary" data-testid="feature-start" onClick={() => onStart(status.startIds)}>
            {status.startLabel}
          </button>
        )}
        {feature.stage === "failed" && feature.steps.length > 0 && (
          <button type="button" data-testid="feature-pass" onClick={() => onPass(feature.id)} title="Skip the remaining steps and open the pull request with the work as it is">
            Pass → Done
          </button>
        )}
        {status.canHold && (
          <button type="button" data-testid="feature-hold" onClick={() => onHold(feature.id)}>
            Hold feature
          </button>
        )}
      </span>
    </article>
  );
}

export function FeatureStrip({ features, tasks, onOpen, onStart, onHold, onPass, onContextMenu }: FeatureStripProps) {
  if (features.length === 0) return null;
  return (
    <section className="feature-strip" data-testid="feature-strip" aria-label="Features">
      {features.map((feature) => (
        <FeatureRow key={feature.id} feature={feature} tasks={tasks} onOpen={onOpen} onStart={onStart} onHold={onHold} onPass={onPass} onContextMenu={onContextMenu} />
      ))}
    </section>
  );
}
