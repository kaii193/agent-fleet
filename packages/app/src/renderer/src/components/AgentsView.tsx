import type { DaemonInfo } from "@agent-fleet/shared";

interface AgentsViewProps {
  daemonInfo: DaemonInfo | null;
  onSetMaxConcurrentRuns: (count: number) => void;
  onRestartDaemon: () => void;
  currentVersion: string | null;
  isCheckingForUpdates: boolean;
  onCheckForUpdates: () => void;
}

const MIN_AGENTS = 1;
const MAX_AGENTS = 16;

export function AgentsView(props: AgentsViewProps) {
  const { daemonInfo } = props;
  const agent = daemonInfo?.agent;

  return (
    <div className="agents-view">
      <section className="agent-setup" data-testid="agent-setup">
        <div className="agent-setup-head">
          <h2>Agent setup</h2>
          <button type="button" className="ghost check-for-updates" data-testid="check-for-updates" disabled={props.isCheckingForUpdates} onClick={props.onCheckForUpdates}>
            {props.isCheckingForUpdates ? "Checking…" : "Check for updates"}
          </button>
          <button type="button" className="ghost" data-testid="restart-daemon" title="Agent đang chạy sẽ dừng, rồi làm tiếp đúng phiên đang dở khi daemon lên lại" onClick={props.onRestartDaemon}>
            ↻ Khởi động lại daemon
          </button>
        </div>
        <dl>
          <dt>App version</dt>
          <dd data-testid="app-version">{props.currentVersion ?? "—"}</dd>
          <dt>Model</dt>
          <dd className="mono">{agent?.model ?? "your Claude Code default"}</dd>
          <dt>Tools</dt>
          <dd>{agent?.allowedTools.join(", ") ?? "—"}</dd>
          <dt>Limits</dt>
          <dd>{agent ? `${agent.maxTurns === null ? "no turn limit" : `${agent.maxTurns} turns`}, ${agent.maxBudgetUsd === null ? "no cost limit" : `$${agent.maxBudgetUsd}`} per run` : "—"}</dd>
          <dt>Task slots</dt>
          <dd className="slot-control">
            {daemonInfo ? (
              <>
                <button type="button" className="ghost" data-testid="slots-down" disabled={daemonInfo.maxConcurrentRuns <= MIN_AGENTS} onClick={() => props.onSetMaxConcurrentRuns(daemonInfo.maxConcurrentRuns - 1)}>
                  −
                </button>
                <strong data-testid="slots-value">{daemonInfo.maxConcurrentRuns}</strong>
                <button type="button" className="ghost" data-testid="slots-up" disabled={daemonInfo.maxConcurrentRuns >= MAX_AGENTS} onClick={() => props.onSetMaxConcurrentRuns(daemonInfo.maxConcurrentRuns + 1)}>
                  +
                </button>
                <span className="muted">task runs at once · applies now · the PR Reviewer Worker has its own limit (Workers tab) and never takes these slots · each agent needs about 0.3–2 GB of RAM</span>
              </>
            ) : (
              "—"
            )}
          </dd>
          <dt>Conflicts</dt>
          <dd>An agent resolves them; its note says what it kept</dd>
          <dt>GitHub issues</dt>
          <dd>{daemonInfo ? (daemonInfo.issuePollMinutes > 0 ? `Checked every ${daemonInfo.issuePollMinutes} min` : "Not checked automatically") : "—"}</dd>
          <dt>Sweep</dt>
          <dd>{daemonInfo ? (daemonInfo.sweepMinutes > 0 ? `Every ${daemonInfo.sweepMinutes} min; stops runs idle for ${daemonInfo.stuckMinutes} min` : "Off") : "—"}</dd>
          <dt>Context</dt>
          <dd>Workspace AGENTS.md + the repository's CLAUDE.md, added to every run</dd>
        </dl>
      </section>
    </div>
  );
}
