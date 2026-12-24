import type { Task, TaskRescueAttempt, TaskRescueGiveUp } from "@agent-fleet/shared";
import { formatDateTime } from "../../format";
import { DetailSection } from "./DetailSection";
import { FullTextWhenShortened, PlainText } from "./PlainText";

const VERDICT_LABELS: Record<TaskRescueAttempt["verdict"], string> = {
  "rewrite-proof": "Rewrote how the goal is proven, then resumed it",
  "fix-command": "Replaced a broken acceptance command, then resumed it",
  decide: "Took a decision, then resumed it",
  retry: "Resumed it as it was",
  "person-part": "Listed a part for the person merging, then resumed the rest",
};

function RescueAttempts({ attempts }: { attempts: readonly TaskRescueAttempt[] }) {
  return (
    <ol className="rescue-attempts" data-testid="task-rescue-attempts">
      {attempts.map((attempt) => (
        <li key={`${attempt.at}-${attempt.reason}`} data-testid="task-rescue-attempt">
          <span className="muted">{formatDateTime(attempt.at)}</span>
          <br />
          <strong>It had stopped because:</strong> <PlainText text={attempt.stoppedBecause} />
          <br />
          <strong>{VERDICT_LABELS[attempt.verdict]}:</strong> <PlainText text={attempt.reason} />
        </li>
      ))}
    </ol>
  );
}

function GaveUp({ mark, attempts }: { mark: TaskRescueGiveUp; attempts: readonly TaskRescueAttempt[] }) {
  const listed = mark.rescues > 0 ? attempts.slice(-mark.rescues) : [];
  const earlier = attempts.slice(0, attempts.length - listed.length);
  return (
    <section className="detail-block" data-testid="task-rescue-gave-up">
      <h3>Rescue gave up</h3>
      <p data-testid="rescue-root-cause">
        <strong>Root cause:</strong> <PlainText text={mark.rootCause} />
      </p>
      <FullTextWhenShortened text={mark.rootCause} />
      <p data-testid="rescue-why">
        <strong>Why the worker stopped:</strong> <PlainText text={mark.why} />
      </p>
      <FullTextWhenShortened text={mark.why} />
      <p className="muted">
        Rescued {mark.rescues} {mark.rescues === 1 ? "time" : "times"} · gave up {formatDateTime(mark.at)}
      </p>
      {listed.length > 0 && <RescueAttempts attempts={listed} />}
      {mark.rescues > listed.length && <p className="muted">Earlier rescues are only in the activity log of the Task Rescue Worker, in the Workers tab.</p>}
      {earlier.length > 0 && (
        <DetailSection title="Rescues before you took it up again" count={earlier.length} testId="task-earlier-rescues">
          <RescueAttempts attempts={earlier} />
        </DetailSection>
      )}
    </section>
  );
}

export function RescueRecord({ task }: { task: Task }) {
  const attempts = task.rescueAttempts ?? [];
  if (task.rescueGaveUp) return <GaveUp mark={task.rescueGaveUp} attempts={attempts} />;
  if (attempts.length === 0) return null;
  return (
    <DetailSection title="Rescues" count={attempts.length} testId="task-rescues">
      <RescueAttempts attempts={attempts} />
    </DetailSection>
  );
}
