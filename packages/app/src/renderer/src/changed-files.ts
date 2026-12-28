import type { PullRequestReview, SuspectChange, Task } from "@agent-fleet/shared";
import { isExistingTestChange, readSuspectChange, suspectActionOf } from "@agent-fleet/shared";
import type { OpenPullRequest } from "./board-pull-requests";

export interface ChangedFile {
  key: string;
  path: string;
  repository: string;
  action: string;
  conclusion: string;
}

const NOT_LOOKED_AT = "Chưa có kết luận của agent review";
const LOOKED_AT = "Agent review đã xem";

function keyOf({ repository, path }: SuspectChange): string {
  return `${repository}:${path}`;
}

function isAbout(line: string, key: string): boolean {
  const change = readSuspectChange(line);
  return change !== null && keyOf(change) === key;
}

function conclusionOf(key: string, reviews: readonly PullRequestReview[]): string {
  const note = reviews.flatMap((review) => review.manualCheckNotes ?? []).find(({ check }) => isAbout(check, key))?.note;
  if (note) return note;
  return reviews.some((review) => review.manualChecksDone.some((check) => isAbout(check, key))) ? LOOKED_AT : NOT_LOOKED_AT;
}

export function changedFilesOf(task: Task, pullRequests: readonly OpenPullRequest[]): ChangedFile[] {
  const reviews = pullRequests.flatMap(({ review }) => (review ? [review] : []));
  const areTestsDue = pullRequests.length === 0 || pullRequests.some((pullRequest) => pullRequest.areTestChangesDue);
  const ownLines = (task.suspectChanges ?? []).filter((line) => areTestsDue || !isExistingTestChange(line));
  const laterLines = reviews.flatMap(({ headChanges, headSha }) => (headChanges?.sha === headSha ? headChanges.lines : [])).filter((line) => areTestsDue || !isExistingTestChange(line));
  const lines = [...ownLines, ...pullRequests.flatMap(({ setupTodos }) => setupTodos), ...laterLines];
  const changes = new Map(lines.flatMap((line) => readSuspectChange(line) ?? []).map((change) => [keyOf(change), change]));
  return [...changes].map(([key, change]) => ({ key, path: change.path, repository: change.repository, action: suspectActionOf(change), conclusion: conclusionOf(key, reviews) }));
}
