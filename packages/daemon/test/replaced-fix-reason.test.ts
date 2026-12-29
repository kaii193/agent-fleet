import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handoverGapOf, type Task, type TaskLanding, type WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenPullRequest, PullRequestSource } from "../src/pr-reviewer.ts";
import { createFleetIn, createStateWithTasks, WAIT } from "./fixtures/fleet.ts";
import { removeFolder } from "./fixtures/reopenable-fleet.ts";

const URL = "https://fake.invalid/pr/25";
const OWN_ID = "aaaaaaaa-own";
const MOVE_ID = "bbbbbbbb-move";
const NOTHING_TO_FIX = "agent kết luận không có gì phải sửa";
const OWN_STOP = "Task sửa CI không tiến thêm.";
const MOVE_STOP = "Task chuyển nhánh không gộp được giá.";
const PR_WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const PULL_REQUEST: OpenPullRequest = { number: 25, title: "Add a price", url: URL, body: "", headRef: "feat/price", headSha: "c", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"], files: ["src/price.ts"] };
const PUSHED: TaskLanding = { projectId: "p1", branch: "fix/price", prUrl: null, autoMerge: false, state: "merged", note: "Merged into feat/price" };
const STALLED: Partial<Task> = { stage: "failed", stopKind: "stalled" };

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-replaced-fix-"));
});
afterEach(() => removeFolder(work));

// The worker made the first fix task; the second came from a move to another base, so only the
// pull request it fixes connects it with the review.
async function openFleet(move: Partial<Task>) {
  const fixes = { fixesPullRequest: { url: URL, branch: PULL_REQUEST.headRef, mergeBase: null } };
  const seeded = await createStateWithTasks(join(work, "tasks"), [
    { id: OWN_ID, title: "Fix CI", ...fixes, ...STALLED, needsPerson: OWN_STOP, createdAt: "2026-12-23T08:00:00.000Z" },
    { id: MOVE_ID, title: "Resolve conflicts with main", isChecked: true, ...fixes, ...move, createdAt: "2026-12-23T09:00:00.000Z" },
  ]);
  const { body: _body, files: _files, ...known } = PULL_REQUEST;
  const saved = { ...known, id: "p1#25", projectId: "p1", repository: "demo", protectedPaths: [], reviewedSha: null, reviewRunId: null, reviewVerdict: null, reviewSummary: null, reviewPath: null, reviewError: null, decision: "blocked", reasons: [], checkedAt: "2026-12-23T10:00:00.000Z", fixTaskIds: [OWN_ID], fixProblems: ["failing-ci"], fixRequestedSha: "c" };
  writeFileSync(join(work, "pr-reviews.json"), JSON.stringify([saved]));
  const comments: string[] = [];
  const source: PullRequestSource = {
    listMine: async () => [PULL_REQUEST],
    failureLog: async () => "test failed",
    squashMerge: async () => Promise.reject(new Error("No merge is expected")),
    upsertStatusComment: async (_repoPath, _number, body) => void comments.push(body),
    readBody: async () => ({ body: "", isOpen: true }),
    writeBody: async (_repoPath, _url, body) => body,
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const { orchestrator } = await createFleetIn(join(work, "tasks"), {
    store: { load: async () => ({ ...seeded, workerSettings: [PR_WORKER] }), save: async () => undefined },
    pullRequests: { source, intervalMinutes: 0, dataDir: work },
    sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(work, "sweeps") },
  });
  const review = () => {
    const [found] = orchestrator.listPullRequestReviews();
    if (!found) throw new Error("The review is gone");
    return found;
  };
  await orchestrator.reviewPullRequestsNow(undefined);
  return { orchestrator, comments, review, ownTask: () => orchestrator.listTasks().find((task) => task.id === OWN_ID) };
}

describe("a stalled fix task of the worker that a move fix task replaced", () => {
  it("leaves the pull request with the stop of the move fix task, which stopped too", async () => {
    const { orchestrator, comments, review, ownTask } = await openFleet({ ...STALLED, needsPerson: MOVE_STOP });
    expect(review().reasons[0]).toContain(OWN_STOP);

    await orchestrator.runSweep();
    expect(ownTask()).toMatchObject({ stage: "not-needed", closure: { kind: "replaced" } });
    await vi.waitFor(() => expect(comments.at(-1)).toContain(MOVE_STOP), WAIT);
    console.log(`Worker fix ${OWN_ID} closed as: ${ownTask()?.closure?.kind}; fixTaskIds of the worker: ${review().fixTaskIds?.join(", ")}\nReported: ${review().reasons.join(" | ")}`);

    expect(review()).toMatchObject({ decision: "needs-human", reportedFixTaskId: MOVE_ID, fixTaskIds: [OWN_ID] });
    expect(review().reasons[0]).toBe(`Không agent nào đang sửa; task sửa ${MOVE_ID.slice(0, 8)} đã dừng: ${MOVE_STOP}`);
    for (const text of [review().reasons.join(), comments.at(-1)]) {
      expect(text).not.toContain(NOTHING_TO_FIX);
      expect(text).not.toContain(OWN_ID.slice(0, 8));
    }
  });

  it("leaves the pull request with the move fix task as the one at work while that one runs", async () => {
    const { orchestrator, comments, review, ownTask } = await openFleet({ stage: "backlog" });
    await orchestrator.runSweep();
    expect(ownTask()?.closure?.kind).toBe("replaced");

    await vi.waitFor(() => expect(comments.at(-1)).toContain(`Agent Fleet đang sửa bằng task \`${MOVE_ID.slice(0, 8)}\``), WAIT);
    expect(review()).toMatchObject({ decision: "blocked", isFixTaskRunning: true, reasons: [expect.stringContaining(`fix task ${MOVE_ID.slice(0, 8)} created`)] });
  });

  it("leaves the pull request with the fix the move fix task pushed", async () => {
    const { orchestrator, review } = await openFleet({ stage: "done", landings: [PUSHED] });
    await orchestrator.runSweep();

    await vi.waitFor(() => expect(review().reasons).toEqual([expect.stringContaining(`fix task ${MOVE_ID.slice(0, 8)} pushed its fix`)]), WAIT);
    expect(review()).toMatchObject({ decision: "blocked", isFixPushed: true });
  });

  it("does not wait for the worker to write the move fix task again, which it never does", async () => {
    const gap = handoverGapOf({ code: "spec", detail: "Which price is right?", items: ["Which price is right?"] });
    const { orchestrator, review } = await openFleet({ stage: "failed", stopKind: "not-ready", handoverGaps: [gap] });
    await orchestrator.runSweep();

    await vi.waitFor(() => expect(review().reasons[0]).toContain(`task sửa ${MOVE_ID.slice(0, 8)} đã dừng`), WAIT);
    expect(review()).toMatchObject({ decision: "needs-human", pendingFix: null });
  });
});
