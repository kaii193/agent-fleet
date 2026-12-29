import { areTestChangesDue, setupTodosOf, standingOf, type PullRequestReview, type PullRequestStanding, type PullRequestStandingKind, type Task, type TaskLanding, type WorkerInfo } from "@agent-fleet/shared";

export interface PullRequestData {
  reviewsByUrl: ReadonlyMap<string, PullRequestReview>;
  fixTasksByUrl: ReadonlyMap<string, readonly Task[]>;
  earlierByUrl: ReadonlyMap<string, string>;
  worker: WorkerInfo | null;
}

export interface OpenPullRequest {
  url: string;
  number: string;
  setupTodos: string[];
  areTestChangesDue: boolean;
  standing: PullRequestStanding;
  review: PullRequestReview | null;
}

export interface SetupTarget {
  url: string;
  number: string;
  items: string[];
}

interface PullRequestSubject {
  url: string;
  projectId: string;
  landing: TaskLanding | null;
}

const URGENCY: Record<PullRequestStandingKind, number> = { setup: 0, "needs-person": 1, "agents-stuck": 2, fixing: 3, waiting: 4 };

export function collectPullRequestData(tasks: readonly Task[], reviews: readonly PullRequestReview[], worker: WorkerInfo | null): PullRequestData {
  const fixTasksByUrl = new Map<string, Task[]>();
  for (const task of tasks) {
    const url = task.fixesPullRequest?.url;
    if (url) fixTasksByUrl.set(url, [...(fixTasksByUrl.get(url) ?? []), task]);
  }
  const earlierByUrl = new Map(tasks.flatMap(({ stack, landings }) => (stack ? landings.flatMap((landing) => (landing.prUrl ? [[landing.prUrl, stack.prUrl] as const] : [])) : [])));
  return { earlierByUrl, reviewsByUrl: new Map(reviews.map((review) => [review.url, review])), fixTasksByUrl, worker };
}

export function numberOfPullRequest(url: string): string {
  return url.split("/").pop() ?? "";
}

export function describePullRequest({ url, projectId, landing }: PullRequestSubject, data: PullRequestData, rescuerActs: boolean): OpenPullRequest {
  const review = data.reviewsByUrl.get(url) ?? null;
  const known = { url, projectId, review, landing, worker: data.worker, fixTasks: data.fixTasksByUrl.get(url) ?? [], rescuerActs, waitsFor: data.earlierByUrl.get(url) ?? null };
  return { url, number: numberOfPullRequest(url), setupTodos: setupTodosOf(known), areTestChangesDue: areTestChangesDue(known), standing: standingOf(known), review };
}

export function openPullRequestsOf(task: Task, data: PullRequestData, rescuerActs: boolean): OpenPullRequest[] {
  return task.landings
    .flatMap((landing) => (landing.state === "open" && landing.prUrl ? [describePullRequest({ url: landing.prUrl, projectId: landing.projectId, landing }, data, rescuerActs)] : []))
    .sort((left, right) => URGENCY[left.standing.kind] - URGENCY[right.standing.kind]);
}

const VERDICT_WORDS = { clear: "không thấy lỗi", blocking: "có lỗi phải sửa" };

export function reviewResultOf(task: Task, pullRequest: OpenPullRequest | undefined): string | null {
  if (!pullRequest) return null;
  const reviewVerdict = pullRequest.review?.reviewVerdict ?? task.reviewVerdict;
  return `Review: ${reviewVerdict ? VERDICT_WORDS[reviewVerdict] : "chưa có kết luận"}`;
}

export function needsPerson({ standing }: Pick<OpenPullRequest, "standing">): boolean {
  return standing.kind === "setup" || standing.kind === "needs-person";
}

export function setupTargetsOf(pullRequests: readonly OpenPullRequest[]): SetupTarget[] {
  return pullRequests.filter(({ standing, setupTodos }) => standing.kind === "setup" && setupTodos.length > 0).map(({ url, number, setupTodos }) => ({ url, number, items: setupTodos }));
}

export function actionLinesOf({ action, reasons }: PullRequestStanding): string[] {
  const joined = reasons.join(" · ");
  if (reasons.length < 2 || !action.endsWith(joined)) return [action];
  return [action.slice(0, -joined.length).trim(), ...reasons].filter(Boolean);
}

export function reasonTextOf({ action, reasons }: PullRequestStanding): string {
  return [action, ...reasons.filter((reason) => !action.includes(reason))].join(" · ");
}
