import { useEffect, useRef } from "react";
import type { Project, PullRequestDecision, PullRequestReview, Task, TaskLanding, WorkerInfo } from "@agent-fleet/shared";
import { followUpHeadingOf, followUpLinesOf, reviewRoundText } from "@agent-fleet/shared";
import { describePullRequest, reasonTextOf, setupTargetsOf, type OpenPullRequest, type PullRequestData, type SetupTarget } from "../board-pull-requests";
import { SetupTodos } from "./SetupTodos";

export interface FocusedPullRequest {
  url: string;
}

interface PullRequestsViewProps {
  tasks: readonly Task[];
  projects: readonly Project[];
  reviews: readonly PullRequestReview[];
  worker: WorkerInfo | null;
  data: PullRequestData | undefined;
  rescuerActs: boolean;
  focus: FocusedPullRequest | null;
  now: Date;
  onOpenTask: (taskId: string) => void;
  onReviewAgain: (id: string) => void;
  onCheckNow: () => void;
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
}

interface DeliveryRow {
  key: string;
  url: string;
  number: string;
  title: string;
  repository: string;
  task: Task | null;
  landing: TaskLanding | null;
  review: PullRequestReview | null;
  followUpTask: Task | null;
  pullRequest: OpenPullRequest | null;
  state: "open" | "merged" | "closed";
  openedAt: string | null;
  settledAt: string | null;
}

const DECISION_LABELS: Record<PullRequestDecision, string> = {
  waiting: "Waiting for CI",
  reviewing: "Being reviewed",
  blocked: "Blocked",
  "needs-human": "Needs you",
  "would-merge": "Would merge",
  merged: "Merged by worker",
  skipped: "Skipped",
};
const RECENT_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isSameDay(iso: string | null, now: Date): boolean {
  if (!iso) return false;
  const date = new Date(iso);
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

function formatWhen(iso: string | null, now: Date): string {
  if (!iso) return "";
  const date = new Date(iso);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return isSameDay(iso, now) ? `today ${time}` : `${date.toLocaleDateString([], { day: "2-digit", month: "2-digit" })} ${time}`;
}

const STANDING_LABELS: Record<OpenPullRequest["standing"]["kind"], string> = { setup: "Waiting for setup", "needs-person": "Needs you", "agents-stuck": "Agent chưa sửa được", fixing: "Waiting for fix", waiting: "Not merged yet" };

interface RowSources {
  tasks: readonly Task[];
  projects: readonly Project[];
  reviews: readonly PullRequestReview[];
  data: PullRequestData | undefined;
  rescuerActs: boolean;
}

function buildRows({ tasks, projects, reviews, data, rescuerActs }: RowSources): DeliveryRow[] {
  const describeOpen = (url: string, projectId: string, landing: TaskLanding | null) => (data ? describePullRequest({ url, projectId, landing }, data, rescuerActs) : null);
  const reviewByUrl = new Map(reviews.map((review) => [review.url, review]));
  const repositoryOf = (projectId: string) => projects.find((project) => project.id === projectId)?.repoPath.split(/[\\/]/).pop() ?? "unknown";
  const followUpTaskOf = (review: PullRequestReview | undefined) => tasks.find((task) => task.id === review?.followUpTaskId) ?? null;
  const rows: DeliveryRow[] = [];
  const seen = new Set<string>();
  for (const task of tasks) {
    for (const landing of task.landings) {
      if (!landing.prUrl || landing.state === "local") continue;
      seen.add(landing.prUrl);
      rows.push({
        key: `${task.id}:${landing.prUrl}`,
        url: landing.prUrl,
        number: landing.prUrl.split("/").pop() ?? "",
        title: task.title,
        repository: repositoryOf(landing.projectId),
        task,
        landing,
        review: reviewByUrl.get(landing.prUrl) ?? null,
        followUpTask: followUpTaskOf(reviewByUrl.get(landing.prUrl)),
        pullRequest: landing.state === "open" ? describeOpen(landing.prUrl, landing.projectId, landing) : null,
        state: landing.state,
        openedAt: landing.openedAt ?? null,
        settledAt: landing.settledAt ?? null,
      });
    }
  }
  for (const review of reviews) {
    if (seen.has(review.url)) continue;
    const isMerged = review.decision === "merged";
    rows.push({ key: review.id, url: review.url, number: String(review.number), title: review.title, repository: review.repository, task: null, landing: null, review, followUpTask: followUpTaskOf(review), pullRequest: isMerged ? null : describeOpen(review.url, review.projectId, null), state: isMerged ? "merged" : "open", openedAt: null, settledAt: isMerged ? (review.mergedAt ?? null) : null });
  }
  return rows;
}

function OpenReason({ pullRequest, onConfirmSetup }: { pullRequest: OpenPullRequest; onConfirmSetup: (targets: readonly SetupTarget[]) => void }) {
  const { standing } = pullRequest;
  const setupTargets = setupTargetsOf([pullRequest]);
  const otherProblems = standing.reasons.slice(1);
  return (
    <div className={`delivery-reason standing-${standing.kind}`} data-testid="delivery-reason">
      <strong>{STANDING_LABELS[standing.kind]}</strong>
      {setupTargets.length === 0 && <span> · {reasonTextOf(standing)}</span>}
      {setupTargets.length > 0 && otherProblems.length > 0 && <span> · {otherProblems.join(" · ")}</span>}
      {setupTargets.map((target) => (
        <SetupTodos key={target.url} target={target} onConfirm={onConfirmSetup} />
      ))}
    </div>
  );
}

function ReviewRound({ review, followUpTask, onOpenTask }: { review: PullRequestReview; followUpTask: Task | null; onOpenTask: (taskId: string) => void }) {
  const round = reviewRoundText(review);
  const followUps = followUpLinesOf(review);
  if (!round && followUps.length === 0) return null;
  return (
    <div className="delivery-round">
      {round && <span data-testid="review-round">{round}</span>}
      {followUps.length > 0 && (
        <div data-testid="review-follow-ups">
          <strong>{followUpHeadingOf(review)}</strong>
          <ul>
            {followUps.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {followUpTask && (
            <button type="button" className="link-button" data-testid="open-follow-up-task" onClick={() => onOpenTask(followUpTask.id)}>
              Mở task: {followUpTask.title}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface DeliveryItemProps {
  row: DeliveryRow;
  isFocused: boolean;
  now: Date;
  onOpenTask: (taskId: string) => void;
  onReviewAgain: (id: string) => void;
  onConfirmSetup: (targets: readonly SetupTarget[]) => void;
}

function DeliveryItem({ row, isFocused, now, onOpenTask, onReviewAgain, onConfirmSetup }: DeliveryItemProps) {
  const canReviewAgain = row.review && (row.review.decision === "blocked" || row.review.decision === "would-merge" || row.review.decision === "needs-human");
  const kind = row.task ? (row.task.integrationBranch ? "Feature" : "Task") : "Your PR";
  const when = row.state === "open" ? formatWhen(row.openedAt, now) : formatWhen(row.settledAt, now);
  return (
    <li className={`delivery-row state-${row.state}`} data-testid="delivery-row" data-pull-request-url={row.url} aria-current={isFocused ? "true" : undefined}>
      <div className="delivery-main">
        <span className={`delivery-kind kind-${kind.toLowerCase().replace(" ", "-")}`}>{kind}</span>
        {row.task ? (
          <button type="button" className="link-button delivery-title" onClick={() => row.task && onOpenTask(row.task.id)}>
            {row.title}
          </button>
        ) : (
          <span className="delivery-title">{row.title}</span>
        )}
        <span className="delivery-meta">
          <span className="mono">{row.repository}</span>
          {row.review && <span> → {row.review.baseRef}</span>}
          {when && <span> · {row.state === "open" ? "opened" : row.state} {when}</span>}
        </span>
      </div>
      <div className="delivery-side">
        {row.review && row.state === "open" && (
          <>
            <span className={`chip checks-${row.review.checks}`}>CI {row.review.checks}</span>
            <span className={`chip decision-${row.review.decision}`} title={row.review.reasons.join("\n")}>
              {DECISION_LABELS[row.review.decision]}
            </span>
          </>
        )}
        <a className={`pr-chip pr-${row.state}`} href={row.url} target="_blank" rel="noreferrer">
          PR #{row.number} ↗
        </a>
      </div>
      {row.pullRequest && <OpenReason pullRequest={row.pullRequest} onConfirmSetup={onConfirmSetup} />}
      {row.review && row.state !== "closed" && <ReviewRound review={row.review} followUpTask={row.followUpTask} onOpenTask={onOpenTask} />}
      {row.review && row.state === "open" && (row.review.reviewSummary || canReviewAgain) && (
        <p className="delivery-note">
          {row.review.reviewSummary && <span>Review: {row.review.reviewSummary}</span>}
          {canReviewAgain && (
            <button type="button" className="ghost" onClick={() => row.review && onReviewAgain(row.review.id)}>
              Review again
            </button>
          )}
        </p>
      )}
    </li>
  );
}

export function PullRequestsView({ tasks, projects, reviews, worker, data, rescuerActs, focus, now, onOpenTask, onReviewAgain, onCheckNow, onConfirmSetup }: PullRequestsViewProps) {
  const view = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focus) return;
    view.current?.querySelector(`[data-pull-request-url="${CSS.escape(focus.url)}"]`)?.scrollIntoView({ block: "center" });
  }, [focus]);
  const rows = buildRows({ tasks, projects, reviews, data, rescuerActs });
  const recentCutoff = now.getTime() - RECENT_DAYS * MS_PER_DAY;
  const waiting = rows.filter((row) => row.state === "open").sort((left, right) => (right.openedAt ?? "").localeCompare(left.openedAt ?? ""));
  const settled = rows
    .filter((row) => row.state !== "open" && Date.parse(row.settledAt ?? row.task?.updatedAt ?? "") >= recentCutoff)
    .sort((left, right) => (right.settledAt ?? "").localeCompare(left.settledAt ?? ""));
  const doneToday = tasks.filter((task) => task.stage === "done" && !task.parentId && task.landings.some((landing) => isSameDay(landing.openedAt ?? null, now) || isSameDay(landing.settledAt ?? null, now))).length;
  const openedToday = rows.filter((row) => isSameDay(row.openedAt, now)).length;
  const mergedToday = rows.filter((row) => row.state === "merged" && isSameDay(row.settledAt, now)).length;
  const section = (title: string, hint: string, items: readonly DeliveryRow[], testId: string) => (
    <section className="delivery-section" data-testid={testId}>
      <header>
        <h2>{title}</h2>
        <span className="count">{items.length}</span>
        <span className="muted">{hint}</span>
      </header>
      {items.length === 0 ? (
        <p className="muted empty">Nothing here.</p>
      ) : (
        <ul className="delivery-list">
          {items.map((row) => (
            <DeliveryItem key={row.key} row={row} isFocused={row.url === focus?.url} now={now} onOpenTask={onOpenTask} onReviewAgain={onReviewAgain} onConfirmSetup={onConfirmSetup} />
          ))}
        </ul>
      )}
    </section>
  );
  return (
    <div ref={view} className="delivery" data-testid="pull-requests-view">
      <div className="delivery-today">
        <strong>Today</strong>
        <span>{doneToday} task(s) finished</span>
        <span>{openedToday} PR(s) opened</span>
        <span>{mergedToday} merged</span>
        <span className="muted">
          <strong>Workers › PR Reviewer Worker</strong> ·{" "}
          {!worker || !worker.isEnabled
            ? "off (turn it on in the Workers tab)"
            : worker.mode === "merge"
              ? "merge mode: it squash-merges pull requests whose review is clear and whose CI passed or did not run."
              : "shadow mode: it reviews each new commit and says what it would do, but never merges or comments."}
        </span>
        <button type="button" onClick={onCheckNow}>
          Check PRs now
        </button>
      </div>
      {section("Open pull requests", "newest first, each with why it is not merged yet", waiting, "delivery-waiting")}
      {section(`Merged or closed in the last ${RECENT_DAYS} days`, "", settled, "delivery-settled")}
    </div>
  );
}
