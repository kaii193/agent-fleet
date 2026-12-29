import type { LandingPullRequest, PendingFix, PullRequestChecks, PullRequestReview, Task, TaskLanding, UnfixableCode } from "./domain.ts";
import { fixTaskStandingOf, isTaskMoving, newestFixTaskOf } from "./fix-task-standing.ts";
import { isExistingTestChange, shortSetupTextsOf } from "./merge-reasons.ts";
import { openSetupTodos, personTodoText } from "./person-todo.ts";
import type { WorkerInfo } from "./protocol.ts";
import { areAgentsStuckOn } from "./stuck-task.ts";

export type PullRequestStandingKind = "setup" | "needs-person" | "agents-stuck" | "fixing" | "waiting";

export interface PullRequestStanding {
  kind: PullRequestStandingKind;
  action: string;
  reasons: string[];
  noFixReason?: string;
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

const SETTLED_STAGES: ReadonlySet<Task["stage"]> = new Set(["done", "failed", "rejected", "not-needed"]);
const LIMITS_OF_THE_WORKER: ReadonlySet<UnfixableCode> = new Set(["tried-enough", "cost-limit"]);
const UNLISTED_AFTER_CHECKS = 2;
const MS_PER_MINUTE = 60_000;
const SAYS_WHAT_TO_DO = /bạn cần|cần bạn/iu;
const PENDING_FIX_ACTIONS: Record<PendingFix, string> = {
  rewrite: "Its fix task was refused; the PR Reviewer Worker writes it again at its next check",
  "update-base": "It was fixed elsewhere; the PR Reviewer Worker brings the base branch into it at its next check",
};
const FIX_IT_YOURSELF = "Bạn cần tự sửa pull request này, hoặc xử lý lý do trên để Agent Fleet sửa tiếp.";

function isReviewNewer(review: PullRequestReview | null, facts: LandingPullRequest | null | undefined): review is PullRequestReview {
  if (!review) return false;
  return !facts || Date.parse(review.checkedAt) >= Date.parse(facts.checkedAt);
}

function areFactsOfReviewedCommit({ review, landing }: Pick<PullRequestStandingInput, "review" | "landing">): boolean {
  return review !== null && landing?.agentHead === review.headSha;
}

function openTodosOf({ review, landing }: Pick<PullRequestStandingInput, "review" | "landing">): string[] {
  const doneOnSameCommit = areFactsOfReviewedCommit({ review, landing }) ? (review?.manualChecksDone ?? []) : [];
  if (isReviewNewer(review, landing?.pullRequest)) return openSetupTodos(review.manualChecks, review.manualChecksDone);
  return openSetupTodos(landing?.pullRequest?.setupTodos ?? [], doneOnSameCommit);
}

// The agent review of the head commit is over, found nothing blocking, and no fix is needed that
// would bring another commit: what it left open is now up to a person.
export function isAgentReviewSettled(review: PullRequestReview): boolean {
  const isReviewed = review.reviewedSha === review.headSha && review.reviewVerdict === "clear" && !review.reviewRunId;
  return isReviewed && review.checks !== "pending" && !conflictsOrFailsCi(review);
}

function willAgentReview({ review, landing, worker, projectId }: PullRequestStandingInput): boolean {
  if (!worker?.isEnabled || !worker.projectIds.includes(projectId)) return false;
  if (knownStateOf({ review, landing })?.isDraft || review?.decision === "skipped") return false;
  return review !== null || !isLongUnlisted(worker, landing?.openedAt ?? null);
}

// A changed old test is first for the agent review, which confirms most of them. It becomes a
// person's work only when that review ended and left it open, or when no such review will come.
export function areTestChangesDue(input: PullRequestStandingInput): boolean {
  if (!willAgentReview(input)) return true;
  const { review, landing, fixTasks, rescuerActs } = input;
  if (!review || !isAgentReviewSettled(review) || fixTasks.some((task) => isTaskMoving(task, rescuerActs))) return false;
  return areFactsOfReviewedCommit(input) || isReviewNewer(review, landing?.pullRequest);
}

export function setupTodosOf(input: PullRequestStandingInput): string[] {
  const todos = openTodosOf(input);
  return todos.some(isExistingTestChange) && !areTestChangesDue(input) ? todos.filter((todo) => !isExistingTestChange(todo)) : todos;
}

function knownStateOf({ review, landing }: Pick<PullRequestStandingInput, "review" | "landing">): KnownState | null {
  return isReviewNewer(review, landing?.pullRequest) ? review : (landing?.pullRequest ?? null);
}

function whyWorkerDoesNotAct(worker: WorkerInfo | null, projectId: string): string | null {
  if (!worker) return "the PR Reviewer Worker is not available";
  if (!worker.isEnabled) return "the PR Reviewer Worker is off";
  if (!worker.projectIds.includes(projectId)) return "the PR Reviewer Worker does not cover this repository";
  if (worker.mode === "shadow") return "the PR Reviewer Worker is in shadow mode and never merges";
  return null;
}

// What the worker will still do by itself about a fix that stopped. The saved value outlives a
// change of the worker's settings, so it only counts while the worker acts on this pull request.
export function comingFixOf(review: PullRequestReview | null, worker: WorkerInfo | null): PendingFix | null {
  if (!review?.pendingFix || review.decision === "skipped") return null;
  return whyWorkerDoesNotAct(worker, review.projectId) === null ? review.pendingFix : null;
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

function conflictsOrFailsCi(state: Pick<KnownState, "mergeable" | "checks"> | null): boolean {
  return state?.mergeable === "CONFLICTING" || state?.checks === "failing";
}

function isBlockedByReview(review: PullRequestReview | null): boolean {
  return review !== null && review.reviewedSha === review.headSha && review.reviewVerdict === "blocking";
}

function hasFixableProblem(review: PullRequestReview): boolean {
  return conflictsOrFailsCi(review) || isBlockedByReview(review);
}

function isFixStillToBeRequested(review: PullRequestReview): boolean {
  return hasFixableProblem(review) && !review.fixError && review.fixRequestedSha !== review.headSha;
}

function fixNotCreatedText(fixError: string): string {
  return `The fix task could not be created: ${fixError}`;
}

// The worker gave this commit up for something other than its limits, so a person has to act. A
// reason saved without a code counts as that too: shown once too often is better than hidden.
function isHandedToPerson({ unfixableReason, unfixableCode, fixRequestedSha, headSha }: PullRequestReview): boolean {
  if (!unfixableReason || fixRequestedSha !== headSha) return false;
  return !unfixableCode || !LIMITS_OF_THE_WORKER.has(unfixableCode);
}

// A conflict, a failing check or a review finding is the agents' work, also after their fixes ended
// without solving it. A fix task that stopped for something only a person has is not.
function areAgentsStuckOnPullRequest(review: PullRequestReview, fixTasks: readonly Task[]): boolean {
  const newest = newestFixTaskOf(fixTasks);
  if (!newest || review.fixError || isHandedToPerson(review) || !hasFixableProblem(review)) return false;
  return newest.stage === "done" || areAgentsStuckOn(newest);
}

function stopOfNewestFixTask({ fixTasks, rescuerActs }: PullRequestStandingInput): string | null {
  const newest = newestFixTaskOf(fixTasks);
  return newest ? fixTaskStandingOf({ taskId: newest.id, task: newest, rescuerActs }).stop : null;
}

function whyNoAgentFixesIt(input: PullRequestStandingInput): string | null {
  const { review, worker, projectId, fixTasks, rescuerActs } = input;
  if (comingFixOf(review, worker) || fixTasks.some((task) => isTaskMoving(task, rescuerActs))) return null;
  if (!conflictsOrFailsCi(knownStateOf(input)) && !isBlockedByReview(review)) return null;
  if (review?.decision === "needs-human" && hasFixableProblem(review)) return review.reasons[0] ?? null;
  if (review?.fixError) return fixNotCreatedText(review.fixError);
  const isTaskComing = review !== null && isFixStillToBeRequested(review) && whyWorkerDoesNotAct(worker, projectId) === null;
  return isTaskComing ? null : stopOfNewestFixTask(input);
}

function withWhatToDo(reason: string): string {
  if (SAYS_WHAT_TO_DO.test(reason.normalize("NFC"))) return reason;
  return `${reason}${/[.!?…]$/.test(reason) ? "" : "."} ${FIX_IT_YOURSELF}`;
}

function didFixSettleSinceCheck(review: PullRequestReview, fixTasks: readonly Task[]): boolean {
  return fixTasks.some((task) => SETTLED_STAGES.has(task.stage) && Date.parse(task.updatedAt) > Date.parse(review.checkedAt));
}

function agentsStuckStanding(reasons: string[]): PullRequestStanding {
  return { kind: "agents-stuck", action: `The agents could not fix it. ${reasons.join(" · ")}`, reasons };
}

function blockedStanding(review: PullRequestReview, fixTasks: readonly Task[]): PullRequestStanding {
  if (review.pendingFix) return { kind: "fixing", action: PENDING_FIX_ACTIONS[review.pendingFix], reasons: review.reasons };
  if (isFixStillToBeRequested(review)) return { kind: "fixing", action: "Agent Fleet creates a task to fix it at its next check", reasons: review.reasons };
  if (didFixSettleSinceCheck(review, fixTasks)) return { kind: "fixing", action: "A fix just ended; the PR Reviewer Worker looks at it again at its next check", reasons: review.reasons };
  const failure = review.fixError ? [fixNotCreatedText(review.fixError)] : [];
  const reasons = [...failure, ...review.reasons];
  if (areAgentsStuckOnPullRequest(review, fixTasks)) return agentsStuckStanding(reasons);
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
      if (areAgentsStuckOnPullRequest(review, fixTasks)) return agentsStuckStanding(reasons);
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

function setupStanding(input: PullRequestStandingInput, setup: readonly string[]): PullRequestStanding {
  const problems = problemsOf(knownStateOf(input));
  const why = whyNoAgentFixesIt(input);
  if (why === null) return { kind: "setup", ...setupWordsOf(setup, problems) };
  const noFixReason = withWhatToDo(why);
  const { action, reasons } = setupWordsOf(setup, [noFixReason, ...problems]);
  return { kind: "setup", action: `${action} · ${noFixReason}`, reasons, noFixReason };
}

export function standingOf(input: PullRequestStandingInput): PullRequestStanding {
  const { review, worker, fixTasks } = input;
  if (review?.decision === "merged") return reviewedStanding(review, fixTasks);
  const setup = setupTodosOf(input).map(personTodoText);
  if (setup.length > 0) return setupStanding(input, setup);
  const moving = fixTasks.find((task) => isTaskMoving(task, input.rescuerActs));
  if (moving) return { kind: "fixing", action: `A task is fixing it: ${moving.title}`, reasons: review?.reasons ?? [`A task is fixing it: ${moving.title}`] };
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
