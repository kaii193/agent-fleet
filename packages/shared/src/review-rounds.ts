import type { PullRequestReview } from "./domain.ts";

// Rounds count the different commits a review blocked, so reviewing the same commit again never
// moves a pull request closer to the relaxed rules of a late round.
export function reviewRoundOf({ headSha, blockedReviews = [] }: Pick<PullRequestReview, "headSha" | "blockedReviews">): number {
  return 1 + new Set(blockedReviews.map((blocked) => blocked.sha).filter((sha) => sha !== headSha)).size;
}

export function reviewRoundText(review: Pick<PullRequestReview, "headSha" | "reviewedSha" | "blockedReviews">): string | null {
  return review.reviewedSha === review.headSha ? `Lần review thứ ${reviewRoundOf(review)}` : null;
}

// Says that the findings became a task only when that task exists.
export function followUpHeadingOf({ followUpTaskId, followUpError }: Pick<PullRequestReview, "followUpTaskId" | "followUpError">): string {
  if (followUpError) return `Chưa tạo được task làm sau: ${followUpError}`;
  return followUpTaskId ? "Chuyển thành task làm sau (không chặn merge)" : "Để làm sau (không chặn merge), chưa có task";
}

export function followUpLinesOf({ followUps = [] }: Pick<PullRequestReview, "followUps">): string[] {
  return followUps.map(({ title, locations }) => (locations.length > 0 ? `${title} (${locations.join(", ")})` : title));
}
