import type { LandingPullRequest, PullRequestChecks, PullRequestReview, Task, TaskLanding } from "./domain.ts";
import { shortSetupTextsOf } from "./merge-reasons.ts";
import { openSetupTodos, personTodoText } from "./person-todo.ts";
import type { WorkerInfo } from "./protocol.ts";

export type PullRequestStandingKind = "setup" | "needs-person" | "waiting";

export interface PullRequestStanding {
  kind: PullRequestStandingKind;
  action: string;
  reasons: string[];
}

export interface PullRequestStandingInput {
  url: string;
  projectId: string;
  review: PullRequestReview | null;
  landing: TaskLanding | null;
  worker: WorkerInfo | null;
  fixTasks: readonly Task[];
  rescuerActs: boolean;
  waitsFor?: string | null;
}

interface KnownState {
  isDraft: boolean;
  mergeable: PullRequestReview["mergeable"];
  checks: PullRequestChecks;
  failingChecks: readonly string[];
}

const MOVING_STAGES: ReadonlySet<Task["stage"]> = new Set(["backlog", "checking", "planning", "developing", "reviewing", "landing"]);
const SETTLED_STAGES: ReadonlySet<Task["stage"]> = new Set(["done", "failed", "rejected", "not-needed"]);
const UNLISTED_AFTER_CHECKS = 2;
const MS_PER_MINUTE = 60_000;

function isReviewNewer(review: PullRequestReview | null, facts: LandingPullRequest | null | undefined): review is PullRequestReview {
  if (!review) return false;
  return !facts || Date.parse(review.checkedAt) >= Date.parse(facts.checkedAt);
}

export function setupTodosOf({ review, landing }: Pick<PullRequestStandingInput, "review" | "landing">): string[] {
  if (isReviewNewer(review, landing?.pullRequest)) return openSetupTodos(review.manualChecks, review.manualChecksDone);
  return landing?.pullRequest?.setupTodos ?? [];
}

function knownStateOf({ review, landing }: Pick<PullRequestStandingInput, "review" | "landing">): KnownState | null {
  return isReviewNewer(review, landing?.pullRequest) ? review : (landing?.pullRequest ?? null);
}

export function isTaskMoving(task: Task, rescuerActs: boolean): boolean {
  if (MOVING_STAGES.has(task.stage)) return true;
  if (task.stage === "on-hold") return task.checkRunId !== null;
  if (task.stage !== "failed" || task.isStoppedByPerson || task.needsPerson !== null || task.rescueGaveUp) return false;
  return task.isRetryable || (rescuerActs && task.steps.length > 0);
}

function whyWorkerDoesNotAct(worker: WorkerInfo | null, projectId: string): string | null {
  if (!worker) return "the PR Reviewer Worker is not available";
  if (!worker.isEnabled) return "the PR Reviewer Worker is off";
  if (!worker.projectIds.includes(projectId)) return "the PR Reviewer Worker does not cover this repository";
  if (worker.mode === "shadow") return "the PR Reviewer Worker is in shadow mode and never merges";
  return null;
}

function problemsOf(state: KnownState | null): string[] {
  if (!state) return [];
  return [
    ...(state.mergeable === "CONFLICTING" ? ["It conflicts with its base branch"] : []),
    ...(state.checks === "failing" ? [`CI failing: ${state.failingChecks.join(", ") || "a check failed"}`] : []),
    ...(state.isDraft ? ["It is a draft"] : []),
  ];
}

export function waitsForEarlierText(earlierUrl: string): string {
  return `Waits for ${earlierUrl} to merge first`;
}

function standingBehindEarlier(input: PullRequestStandingInput, earlierUrl: string): PullRequestStanding | null {
  const why = waitsForEarlierText(earlierUrl);
  const problems = problemsOf(knownStateOf(input));
  const isWorkerActing = whyWorkerDoesNotAct(input.worker, input.projectId) === null;
  if (problems.length > 0 && !isWorkerActing) return { kind: "needs-person", action: `${problems.join(". ")}. Fix it, but do not merge it yet: ${why}.`, reasons: [...problems, why] };
  const isStoppedByReview = input.review?.decision === "blocked" || input.review?.decision === "needs-human" || input.review?.decision === "skipped";
  return isWorkerActing && (problems.length > 0 || isStoppedByReview) ? null : { kind: "waiting", action: why, reasons: [why] };
}

function standingWithoutWorker(input: PullRequestStandingInput, why: string): PullRequestStanding {
  const state = knownStateOf(input);
  const problems = problemsOf(state);
  if (input.landing?.autoMerge && problems.length === 0) return { kind: "waiting", action: "GitHub merges it by itself once its checks pass", reasons: ["GitHub auto-merge is on"] };
  if (problems.length > 0) return { kind: "needs-person", action: `${problems.join(". ")}. Fix it, then merge it yourself: ${why}.`, reasons: [...problems, why] };
  const pending = state?.checks === "pending" ? " once CI passes" : "";
  return { kind: "needs-person", action: `Merge it yourself${pending}: ${why}.`, reasons: [why] };
}

function isLongUnlisted(worker: WorkerInfo, openedAt: string | null): boolean {
  if (!worker.lastCheckedAt || !openedAt) return false;
  return Date.parse(worker.lastCheckedAt) - Date.parse(openedAt) > UNLISTED_AFTER_CHECKS * worker.intervalMinutes * MS_PER_MINUTE;
}

function isFixStillToBeRequested(review: PullRequestReview): boolean {
  const isFixable = review.mergeable === "CONFLICTING" || review.checks === "failing" || (review.reviewedSha === review.headSha && review.reviewVerdict === "blocking");
  return isFixable && !review.fixError && review.fixRequestedSha !== review.headSha;
}

function didFixSettleSinceCheck(review: PullRequestReview, fixTasks: readonly Task[]): boolean {
  return fixTasks.some((task) => SETTLED_STAGES.has(task.stage) && Date.parse(task.updatedAt) > Date.parse(review.checkedAt));
}

function blockedStanding(review: PullRequestReview, fixTasks: readonly Task[]): PullRequestStanding {
  if (isFixStillToBeRequested(review)) return { kind: "waiting", action: "Agent Fleet creates a task to fix it at its next check", reasons: review.reasons };
  if (didFixSettleSinceCheck(review, fixTasks)) return { kind: "waiting", action: "A fix just ended; the PR Reviewer Worker looks at it again at its next check", reasons: review.reasons };
  const failure = review.fixError ? [`The fix task could not be created: ${review.fixError}`] : [];
  const reasons = [...failure, ...review.reasons];
  return { kind: "needs-person", action: `Fix it yourself, no agent is working on it. ${reasons.join(" · ")}`, reasons };
}

function reviewedStanding(review: PullRequestReview, fixTasks: readonly Task[]): PullRequestStanding {
  const { reasons } = review;
  switch (review.decision) {
    case "waiting":
      return { kind: "waiting", action: reasons[0] ?? "Waiting for CI", reasons };
    case "reviewing":
      return { kind: "waiting", action: "An agent is reviewing it", reasons };
    case "merged":
      return { kind: "waiting", action: "It was merged", reasons };
    case "blocked":
      return blockedStanding(review, fixTasks);
    case "needs-human":
      return { kind: "needs-person", action: reasons.join(" · ") || "Review and merge it yourself", reasons };
    case "skipped":
      return { kind: "needs-person", action: `The PR Reviewer Worker skips it (${reasons.join(" · ")}). Make it ready, or merge it yourself.`, reasons };
    case "would-merge":
      return { kind: "waiting", action: "The PR Reviewer Worker merges it at its next check", reasons };
  }
}

function setupWordsOf(setup: readonly string[], problems: readonly string[]): Pick<PullRequestStanding, "action" | "reasons"> {
  const text = shortSetupTextsOf(setup).join(" · ");
  if (text !== setup.join(" · ")) return { action: `Cần bạn xem rồi xác nhận: ${text}`, reasons: [text, ...problems] };
  return { action: `Do this, then confirm it: ${text}`, reasons: [`Waiting for setup only a person can do: ${text}`, ...problems] };
}

export function standingOf(input: PullRequestStandingInput): PullRequestStanding {
  const { review, worker, fixTasks } = input;
  if (review?.decision === "merged") return reviewedStanding(review, fixTasks);
  const setup = setupTodosOf(input).map(personTodoText);
  if (setup.length > 0) {
    const problems = problemsOf(knownStateOf(input));
    return { kind: "setup", ...setupWordsOf(setup, problems) };
  }
  const moving = fixTasks.find((task) => isTaskMoving(task, input.rescuerActs));
  if (moving) return { kind: "waiting", action: `A task is fixing it: ${moving.title}`, reasons: review?.reasons ?? [`A task is fixing it: ${moving.title}`] };
  const behindEarlier = input.waitsFor ? standingBehindEarlier(input, input.waitsFor) : null;
  if (behindEarlier) return behindEarlier;
  const whyNotActing = whyWorkerDoesNotAct(worker, input.projectId);
  if (whyNotActing !== null || !worker) return standingWithoutWorker(input, whyNotActing ?? "the PR Reviewer Worker is not available");
  if (!review) {
    if (!isLongUnlisted(worker, input.landing?.openedAt ?? null)) return { kind: "waiting", action: "The PR Reviewer Worker reviews it at its next check", reasons: ["Not checked by the PR Reviewer Worker yet"] };
    const why = "the PR Reviewer Worker does not find it among your open pull requests";
    return { kind: "needs-person", action: `Merge it yourself: ${why}.`, reasons: [why] };
  }
  const stuckFix = fixTasks.find((task) => !SETTLED_STAGES.has(task.stage));
  if (stuckFix) return { kind: "needs-person", action: `Its fix task waits for you: ${stuckFix.title}`, reasons: [`Not merged while its fix task is unfinished: ${stuckFix.title}`, ...review.reasons] };
  return reviewedStanding(review, fixTasks);
}
