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
  it("does not merge when no criterion was run again", async () => {
    const { review, merges } = await decisionAfterReview(work, { criteria: [TOTAL_CRITERION], proofChecks: [] });

    expect(merges).toEqual([]);
    expect(review.reasons).toEqual(["1 tiêu chí chưa được chạy lại", "Cần bạn xem rồi merge"]);
  });

  it("does not merge when only the first of two criteria was run again", async () => {
    const { review, merges } = await decisionAfterReview(work, { criteria: [TOTAL_CRITERION, DISCOUNT_CRITERION], proofChecks: [proofCheckOf(TOTAL_CRITERION, "rerun")] });

    expect(merges).toEqual([]);
    expect(review.reasons).toEqual(["1 tiêu chí chưa được chạy lại", "Cần bạn xem rồi merge"]);
  });
});
