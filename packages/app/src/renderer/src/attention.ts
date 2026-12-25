import type { PullRequestReview, Task, TaskStage } from "@agent-fleet/shared";
import { groupKeyOf, isNeedsYouGroup, pullRequestsOf, type BoardContext, type GroupKey } from "./board-groups";
import { describePullRequest, type OpenPullRequest } from "./board-pull-requests";
import { personActionOf } from "./task-detail-model";
import { statusLineOf } from "./task-status-line";
import { readItem, saveItem } from "./view-memory";

export interface AttentionItem {
  key: string;
  taskId: string | null;
  title: string;
  action: string;
  pullRequestUrls: string[];
  isCoveredByFixTask: boolean;
}

export interface AnnouncementPlan {
  toAnnounce: AttentionItem[];
  announcedKeys: string[];
}

export interface AnnouncementText {
  title: string;
  body: string;
}

export const GROUP_WINDOW_MS = 10_000;
export const GROUP_FROM = 3;
const TITLES_IN_SUMMARY = 3;
const ANNOUNCED_KEY = "agent-fleet.announced";
const GROUPS_CAUSED_BY_THE_TASK: ReadonlySet<GroupKey> = new Set(["decide", "rescue-gave-up"]);
const STAGES_WAITING_ON_PULL_REQUEST: ReadonlySet<TaskStage> = new Set(["landing", "done"]);

const taskKeyOf = (taskId: string): string => `task:${taskId}`;
const pullRequestKeyOf = (url: string): string => `pull-request:${url}`;

function hasPullRequest(task: Task, url: string): boolean {
  return task.landings.some((landing) => landing.state === "open" && landing.prUrl === url);
}

function isFixTaskWaitingForPerson(url: string, board: BoardContext): boolean {
  const fixTasks = board.pullRequests?.fixTasksByUrl.get(url) ?? [];
  return fixTasks.some((task) => !hasPullRequest(task, url) && isNeedsYouGroup(groupKeyOf(task, board)));
}

function attentionCausesOf(pullRequests: readonly OpenPullRequest[], board: BoardContext): Pick<AttentionItem, "pullRequestUrls" | "isCoveredByFixTask"> {
  const causes = pullRequests.filter(({ standing }) => standing.kind !== "waiting");
  const isCoveredByFixTask = causes.length > 0 && causes.every(({ url, standing }) => standing.kind === "needs-person" && isFixTaskWaitingForPerson(url, board));
  return { pullRequestUrls: causes.map(({ url }) => url), isCoveredByFixTask };
}

function attentionOfTask(task: Task, board: BoardContext): AttentionItem[] {
  const group = groupKeyOf(task, board);
  if (!isNeedsYouGroup(group)) return [];
  const causes = attentionCausesOf(GROUPS_CAUSED_BY_THE_TASK.has(group) ? [] : pullRequestsOf(task, board), board);
  return [{ key: taskKeyOf(task.id), taskId: task.id, title: task.title, action: personActionOf(task, board) ?? statusLineOf(task, { group, waitsFor: [] }), ...causes }];
}

function attentionOfReview(review: PullRequestReview, board: BoardContext): AttentionItem[] {
  if (!board.pullRequests) return [];
  const pullRequest = describePullRequest({ url: review.url, projectId: review.projectId, landing: null }, board.pullRequests, board.rescuerActs);
  if (pullRequest.standing.kind === "waiting") return [];
  return [{ key: pullRequestKeyOf(review.url), taskId: null, title: `${review.repository} #${review.number} ${review.title}`, action: pullRequest.standing.action, ...attentionCausesOf([pullRequest], board) }];
}

export function attentionItemsOf(tasks: readonly Task[], board: BoardContext): AttentionItem[] {
  const urlsWithTask = new Set(tasks.filter((task) => task.stage !== "not-needed").flatMap((task) => task.landings.flatMap((landing) => (landing.prUrl ? [landing.prUrl] : []))));
  const reviewsWithoutTask = [...(board.pullRequests?.reviewsByUrl.values() ?? [])].filter((review) => !urlsWithTask.has(review.url));
  return [...tasks.flatMap((task) => attentionOfTask(task, board)), ...reviewsWithoutTask.flatMap((review) => attentionOfReview(review, board))];
}

function isRecomputingMergeability(review: PullRequestReview): boolean {
  return review.mergeable === "UNKNOWN" && review.checks !== "pending";
}

export function settlingKeysOf(tasks: readonly Task[], board: BoardContext): string[] {
  const tasksWaitingOnPullRequest = tasks.filter((task) => STAGES_WAITING_ON_PULL_REQUEST.has(task.stage));
  const recomputing = [...(board.pullRequests?.reviewsByUrl.values() ?? [])].filter(isRecomputingMergeability).flatMap(({ url }) => [pullRequestKeyOf(url), ...tasksWaitingOnPullRequest.filter((task) => hasPullRequest(task, url)).map((task) => taskKeyOf(task.id))]);
  const landing = tasks.filter((task) => task.stage === "landing").flatMap((task) => task.landings.flatMap(({ prUrl }) => (prUrl ? [pullRequestKeyOf(prUrl)] : [])));
  return [...new Set([...recomputing, ...landing])];
}

export function announcementKeysOf(item: AttentionItem): string[] {
  return [...new Set([item.key, ...item.pullRequestUrls.map(pullRequestKeyOf)])];
}

function isAnnounced(item: AttentionItem, known: ReadonlySet<string>): boolean {
  if (known.has(item.key)) return true;
  return item.pullRequestUrls.length > 0 && item.pullRequestUrls.every((url) => known.has(pullRequestKeyOf(url)));
}

export function planAnnouncements(items: readonly AttentionItem[], announced: readonly string[] | null, settlingKeys: readonly string[] = []): AnnouncementPlan {
  const currentKeys = items.flatMap(announcementKeysOf);
  if (announced === null) return { toAnnounce: [], announcedKeys: [...new Set(currentKeys)] };
  const known = new Set(announced);
  const toAnnounce: AttentionItem[] = [];
  for (const item of items) {
    if (!item.isCoveredByFixTask && !isAnnounced(item, known)) toAnnounce.push(item);
    for (const key of announcementKeysOf(item)) known.add(key);
  }
  const settling = new Set(settlingKeys);
  return { toAnnounce, announcedKeys: [...new Set([...currentKeys, ...announced.filter((key) => settling.has(key))])] };
}

function summaryOf(items: readonly AttentionItem[]): AnnouncementText {
  const listed = items.slice(0, TITLES_IN_SUMMARY).map((item) => item.title).join(" · ");
  const hiddenCount = items.length - TITLES_IN_SUMMARY;
  return { title: `${items.length} things need you`, body: hiddenCount > 0 ? `${listed} and ${hiddenCount} more` : listed };
}

export interface Announcement extends AnnouncementText {
  items: AttentionItem[];
}

export function announcementsOf(items: readonly AttentionItem[]): Announcement[] {
  if (items.length >= GROUP_FROM) return [{ ...summaryOf(items), items: [...items] }];
  return items.map((item) => ({ title: `Needs you: ${item.title}`, body: item.action, items: [item] }));
}

export function readAnnouncedKeys(): string[] | null {
  const saved = readItem(ANNOUNCED_KEY);
  if (saved === null) return null;
  try {
    const parsed: unknown = JSON.parse(saved);
    return Array.isArray(parsed) && parsed.every((key) => typeof key === "string") ? parsed : null;
  } catch {
    return null;
  }
}

export function saveAnnouncedKeys(keys: readonly string[]): void {
  saveItem(ANNOUNCED_KEY, JSON.stringify(keys));
}
