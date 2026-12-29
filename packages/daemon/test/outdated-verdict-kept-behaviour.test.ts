import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decisionAfterReview, DISCOUNT_CRITERION, proofCheckOf, TOTAL_CRITERION, WAIT } from "./fixtures/outdated-verdict.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-outdated-verdict-"));
});
afterEach(() => vi.waitFor(() => rmSync(work, { recursive: true, force: true }), WAIT));

describe("a newer cleared commit of a stopped task", () => {
  it("still merges when every criterion was run again and passed", async () => {
    const { merges } = await decisionAfterReview(work, { criteria: [TOTAL_CRITERION, DISCOUNT_CRITERION], proofChecks: [proofCheckOf(TOTAL_CRITERION, "rerun"), proofCheckOf(DISCOUNT_CRITERION, "rerun")] });

    expect(merges).toHaveLength(1);
  });

  it("does not count a criterion checked by hand as one that was not run again", async () => {
    const { review } = await decisionAfterReview(work, { criteria: [TOTAL_CRITERION, "Giỏ hàng dễ nhìn (kiểm tay)"], proofChecks: [proofCheckOf(TOTAL_CRITERION, "rerun")] });

    expect(review.reasons).toContain("1 tiêu chí cần bạn kiểm tay");
    expect(review.reasons.join()).not.toContain("chưa được chạy lại");
  });

  it("still holds the merge for a criterion that failed when run again", async () => {
    const { review, merges } = await decisionAfterReview(work, { criteria: [TOTAL_CRITERION], proofChecks: [proofCheckOf(TOTAL_CRITERION, "failed")] });

    expect(merges).toEqual([]);
    expect(review.reasons).toEqual(["1 tiêu chí chạy lại không đạt", "Cần bạn xem rồi merge"]);
  });
});
