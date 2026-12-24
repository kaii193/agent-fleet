import type { PullRequestReview, Task } from "@agent-fleet/shared";
import { groupKeyOf, isNeedsYouGroup, type BoardContext } from "./board-groups";
import { describePullRequest } from "./board-pull-requests";
import { personActionOf } from "./task-detail-model";
import { statusLineOf } from "./task-status-line";
import { readItem, saveItem } from "./view-memory";

export interface AttentionItem {
  key: string;
  taskId: string | null;
  title: string;
  action: string;
}

export interface AnnouncementPlan {
  toAnnounce: AttentionItem[];
  announcedKeys: string[];
}

const ANNOUNCED_KEY = "agent-fleet.announced";

function attentionOfTask(task: Task, board: BoardContext): AttentionItem[] {
  const group = groupKeyOf(task, board);
  if (!isNeedsYouGroup(group)) return [];
  return [{ key: `task:${task.id}`, taskId: task.id, title: task.title, action: personActionOf(task, board) ?? statusLineOf(task, { group, waitsFor: [] }) }];
}

function attentionOfReview(review: PullRequestReview, board: BoardContext): AttentionItem[] {
  if (!board.pullRequests) return [];
  const { standing } = describePullRequest({ url: review.url, projectId: review.projectId, landing: null }, board.pullRequests, board.rescuerActs);
  if (standing.kind === "waiting") return [];
  return [{ key: `pull-request:${review.url}`, taskId: null, title: `${review.repository} #${review.number} ${review.title}`, action: standing.action }];
}

export function attentionItemsOf(tasks: readonly Task[], board: BoardContext): AttentionItem[] {
  const urlsWithTask = new Set(tasks.flatMap((task) => task.landings.flatMap((landing) => (landing.prUrl ? [landing.prUrl] : []))));
  const reviewsWithoutTask = [...(board.pullRequests?.reviewsByUrl.values() ?? [])].filter((review) => !urlsWithTask.has(review.url));
  return [...tasks.flatMap((task) => attentionOfTask(task, board)), ...reviewsWithoutTask.flatMap((review) => attentionOfReview(review, board))];
}

export function planAnnouncements(items: readonly AttentionItem[], announced: readonly string[] | null): AnnouncementPlan {
  const announcedKeys = items.map((item) => item.key);
  if (announced === null) return { toAnnounce: [], announcedKeys };
  const known = new Set(announced);
  return { toAnnounce: items.filter((item) => !known.has(item.key)), announcedKeys };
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
