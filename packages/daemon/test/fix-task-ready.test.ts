import type { HandoverGap, PullRequestReview, Task } from "@agent-fleet/shared";
import { criteriaOf, handoverGapsShownOf, mustEditBeforeResume, rejectionTextOf } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { conflictFixText, failureFixText, newTestFileFor } from "../src/fix-task-text.ts";
import { fixTaskStandingOf } from "../src/fix-task-standing.ts";
import { fixTaskInputOf } from "../src/fix-task-writer.ts";
import { findHandoverGaps, findProofPlanGaps } from "../src/handover-gate.ts";
import { decide, statusCommentOf } from "../src/pr-reviewer.ts";
import { condenseReviewReport } from "../src/review-findings.ts";

const PULL_REQUEST = { number: 12, title: "Add a cart", url: "https://fake.invalid/pr/12", branch: "feat/cart", baseRef: "main" };
const READY = { landsByPullRequest: true, rescuerActs: true, developerCommands: ["*"] };
const LIMIT = 4_000;

const draft = (fields: Partial<Task>) => ({ criteria: [], description: "", goal: null, acceptance: [], parentId: null, integrationBranch: null, fixesPullRequest: { url: PULL_REQUEST.url }, ...fields }) as unknown as Task;
const rejected = (fields: Partial<Task>) => draft({ stage: "failed", stopKind: "not-ready", ...fields });

function longReport(findingCount: number): string {
  const findings = Array.from({ length: findingCount }, (_, index) => `### ${index + 1}. Defect number ${index + 1}\n\`src/part-${index + 1}.ts:${index + 10}\`\n- Failure scenario: input ${index + 1} crashes. ${"Long story. ".repeat(80)}\n\`\`\`\n## Not a heading\n${"output ".repeat(200)}\n\`\`\``);
  return `# Review\n**${findingCount} Important**\n\n## Important\n${findings.join("\n\n")}\n\n## Nit\n${"small thing ".repeat(500)}\n\nSummary: Có lỗi.\nVerdict: blocking\n`;
}

describe("condenseReviewReport", () => {
  it("returns a report that fits unchanged", () => {
    expect(condenseReviewReport("short", LIMIT)).toBe("short");
  });

  it("keeps the title, place and scenario of every Important finding within the limit", () => {
    const condensed = condenseReviewReport(longReport(7), LIMIT);

    expect(condensed.length).toBeLessThanOrEqual(LIMIT);
    for (let index = 1; index <= 7; index += 1) {
      expect(condensed).toContain(`Defect number ${index}\n`);
      expect(condensed).toContain(`src/part-${index}.ts:${index + 9}`);
      expect(condensed).toContain(`input ${index} crashes`);
    }
    expect(condensed).not.toContain("small thing");
  });

  it("keeps every finding even when they alone pass the limit", () => {
    const condensed = condenseReviewReport(longReport(30), 1_000);

    for (let index = 1; index <= 30; index += 1) expect(condensed).toContain(`src/part-${index}.ts:${index + 9}`);
  });

  it("finds a place that is only named inside a code block", () => {
    const report = `## Important\n### 1. Broken\n\`\`\`\nat src/deep.ts:77\n\`\`\`\n\n## Nit\n${"x ".repeat(3_000)}`;

    expect(condenseReviewReport(report, 300)).toContain("src/deep.ts:77");
  });

  it("keeps each line that names a place when the report has no Important section", () => {
    const report = `Intro\n${"filler text\n".repeat(600)}The cart crashes\nsrc/cart.ts:42\n${"more filler\n".repeat(600)}`;
    const condensed = condenseReviewReport(report, LIMIT);

    expect(condensed).toContain("The cart crashes\nsrc/cart.ts:42");
    expect(condensed.length).toBeLessThanOrEqual(LIMIT);
  });
});

describe("the standard fix task texts", () => {
  const means = { checkCommands: ["pnpm lint", "pnpm test"], developerCommands: ["*"], changedFiles: ["README.md", "src/cart.ts", "src/cart.test.ts"], repositoryFiles: [] };
  const failed = { ...PULL_REQUEST, failingChecks: ["test"], reviewSummary: null, log: "- not a criterion" };

  it.each(["failing-ci", "review-findings"] as const)("pass the first gate for %s", (problem) => {
    const description = failureFixText({ ...failed, problem }, means);

    expect(criteriaOf(description)).toHaveLength(2);
    expect(findHandoverGaps(draft({ description }), READY)).toEqual([]);
    expect(description).toContain("Proof: `test -f src/fix-pr-12.test.ts && pnpm test src/fix-pr-12.test.ts`");
  });

  it("pass the first gate for a conflict, with a command the developer may run", () => {
    const withGit = conflictFixText(PULL_REQUEST, "It conflicts.", means);
    const withoutGit = conflictFixText(PULL_REQUEST, "It conflicts.", { ...means, checkCommands: ["pnpm lint"], developerCommands: ["pnpm lint"] });

    expect(withGit).toContain("diff --check origin/main");
    expect(withoutGit).toContain("Proof: `pnpm lint`");
    for (const description of [withGit, withoutGit]) expect(findHandoverGaps(draft({ description }), READY)).toEqual([]);
  });

  it("still say how each criterion is proven when no command is allowed", () => {
    const description = failureFixText({ ...failed, problem: "failing-ci" }, { checkCommands: [], developerCommands: [], changedFiles: [], repositoryFiles: [] });

    expect(findHandoverGaps(draft({ description }), READY)).toEqual([]);
  });

  it.each([
    [["app/store.py"], "app/test_fix_pr_12.py"],
    [["web/a.tsx"], "web/fix-pr-12.test.ts"],
    [["web/a.spec.ts"], "web/fix-pr-12.spec.ts"],
    [["deploy/run.py", ".github/x.js", "docs/a.md"], null],
    [["app/[id]/page.tsx"], null],
  ])("name the new test of %j", (changedFiles, expected) => {
    expect(newTestFileFor(12, { changedFiles, repositoryFiles: [] }, "make test")).toBe(expected);
  });

  it("puts the new test beside the closest existing test when the pull request changes only docs", () => {
    const repositoryFiles = ["packages/api/test/a.test.ts", "packages/web/test/b.test.ts", "deploy/c.test.ts"];

    expect(newTestFileFor(12, { changedFiles: ["packages/web/README.md"], repositoryFiles }, "pnpm test")).toBe("packages/web/test/fix-pr-12.test.ts");
  });

  it("names a test the pull request does not have yet, so a second fix still has a failing proof", () => {
    const repositoryFiles = ["src/fix-pr-12.test.ts", "src/fix-pr-12-2.test.ts"];

    expect(newTestFileFor(12, { changedFiles: ["src/cart.ts"], repositoryFiles }, "pnpm test")).toBe("src/fix-pr-12-3.test.ts");
  });

  it("writes the test in a language the test command runs", () => {
    const changedFiles = ["web/a.ts", "app/store.py"];

    expect(newTestFileFor(12, { changedFiles, repositoryFiles: [] }, "uv run pytest")).toBe("app/test_fix_pr_12.py");
    expect(newTestFileFor(12, { changedFiles: ["web/a.ts"], repositoryFiles: [] }, "uv run pytest")).toBeNull();
  });

  it("asks for a new test besides the marker check, which passes when a file was changed on one side and deleted on the other", () => {
    const description = conflictFixText(PULL_REQUEST, "It conflicts.", means);

    expect(description).toContain("diff --check origin/main && test -f src/fix-pr-12.test.ts && pnpm test src/fix-pr-12.test.ts`");
  });

  it("proves a conflict with a new test when the developer may only run the tests", () => {
    const description = conflictFixText(PULL_REQUEST, "It conflicts.", { checkCommands: ["pnpm test"], developerCommands: ["pnpm test"], changedFiles: ["notes.txt"], repositoryFiles: ["test/a.test.mjs"] });

    expect(description).toContain("Proof: `pnpm test test/fix-pr-12.test.mjs`");
    expect(description).not.toContain("diff --check");
  });
});

describe("what a fix task says about its pull request", () => {
  const facts = { taskId: "12345678-9", rescuerActs: true };
  const fixTask = (fields: Partial<Task>) => draft({ steps: [], needsPerson: null, isRetryable: false, ...fields });

  it.each([["developing", {}], ["checking", {}], ["failed", { isRetryable: true }]] as const)("counts as running while it is %s %j", (stage, fields) => {
    expect(fixTaskStandingOf({ ...facts, task: fixTask({ stage, ...fields }) })).toEqual({ isRunning: true, stop: null });
  });

  it.each([
    ["was refused at intake", fixTask({ stage: "failed", stopKind: "not-ready", needsPerson: "x", description: "Do it.\n\nDone when:\n- a shows" }), "1 tiêu chí chưa ghi cách chứng minh"],
    ["stopped for a person", fixTask({ stage: "failed", stopKind: "budget", needsPerson: "Hết ngân sách." }), "Hết ngân sách."],
    ["waits for a person", fixTask({ stage: "on-hold", checkRunId: null }), "task đang chờ bạn"],
    ["was deleted", undefined, "task đã bị xoá"],
  ])("gives the reason when it %s", (_, task, reason) => {
    const { isRunning, stop } = fixTaskStandingOf({ ...facts, task });

    expect(isRunning).toBe(false);
    expect(stop).toContain("Không agent nào đang sửa; task sửa 12345678 đã dừng");
    expect(stop).toContain(reason);
  });

  it("is neither running nor stopped once it is done", () => {
    expect(fixTaskStandingOf({ ...facts, task: fixTask({ stage: "done" }) })).toEqual({ isRunning: false, stop: null });
  });
});

describe("a blocked pull request", () => {
  const review = { baseRef: "main", headSha: "a", fixRequestedSha: "a", fixTaskIds: ["12345678-9"], labels: [], failingChecks: ["test"], checks: "failing", mergeable: "MERGEABLE", manualChecks: ["Bật khoá"], manualChecksDone: [], reviewSummary: null, fixTaskStop: null, isFixTaskRunning: false } as unknown as PullRequestReview;
  const commentOf = (fields: Partial<PullRequestReview>) => statusCommentOf({ ...review, ...fields, ...decide({ ...review, ...fields }) }, true) ?? "";
  const CLAIM = "đang sửa bằng task";

  it.each([{ checks: "failing" }, { mergeable: "CONFLICTING" }] as const)("names a running fix task: %j", (problem) => {
    expect(commentOf({ ...problem, isFixTaskRunning: true })).toContain(CLAIM);
  });

  it.each([{ checks: "failing" }, { mergeable: "CONFLICTING" }] as const)("does not say an agent works on it after the fix task ended: %j", (problem) => {
    const { decision, reasons } = decide({ ...review, ...problem });

    expect(decision).toBe("blocked");
    expect(reasons.join()).toContain("ended, no new commit");
    expect(commentOf(problem)).not.toContain(CLAIM);
  });

  it.each([{ checks: "failing" }, { mergeable: "CONFLICTING" }] as const)("needs a person with the reason when the fix task stopped, also beside open boxes: %j", (problem) => {
    const stopped = { ...problem, fixTaskStop: "Không agent nào đang sửa; lý do" };

    expect(decide({ ...review, ...stopped })).toMatchObject({ decision: "needs-human", reasons: [stopped.fixTaskStop, expect.any(String)] });
    expect(commentOf(stopped)).toContain(stopped.fixTaskStop);
    expect(commentOf(stopped)).toContain("Bật khoá");
  });

  it("forgets a stopped fix task when a new commit arrives", () => {
    expect(decide({ ...review, headSha: "b", fixTaskStop: "lý do" })).toEqual({ decision: "blocked", reasons: ["CI failing: test"] });
  });

  it("says why no fix task could be created", () => {
    expect(commentOf({ fixTaskIds: [], fixRequestedSha: null, fixError: "gh không chạy được" })).toContain("gh không chạy được");
  });
});

describe("fixTaskInputOf", () => {
  const context = { problem: "review-findings" as const, repository: "shop", number: 12, title: "t", branch: "b", baseRef: "main", failingChecks: [], developerCommands: ["pnpm test"], changedFiles: ["a.ts"], log: "x".repeat(30_000) };

  it("keeps the head and the whole log", () => {
    const input = fixTaskInputOf(context);

    expect(input.startsWith("Repository: shop")).toBe(true);
    expect(input).toContain(context.log);
  });

  it("hands over the refused task and each gap", () => {
    const input = fixTaskInputOf({ ...context, previous: { description: "old text", goal: null, gaps: ["gap one", "gap two"] } });

    expect(input).toContain("- gap one\n- gap two");
    expect(input).toContain("old text");
  });
});

describe("why a task was refused", () => {
  const description = "Do it.\n\nDone when:\n- a shows\n- b shows\n- c shows — Proof: a script";

  it("counts the criteria with no proof and says what to do", () => {
    const task = rejected({ description, handoverGaps: findHandoverGaps(draft({ description }), READY) });

    expect(rejectionTextOf(task)).toBe("Task bị từ chối: 2 tiêu chí chưa ghi cách chứng minh. Bạn cần sửa task: thêm “— Proof: …” vào cuối mỗi tiêu chí, hoặc “(kiểm tay)” nếu bạn tự kiểm.");
    expect(handoverGapsShownOf(task)[0]?.items).toEqual(["a shows", "b shows"]);
    expect(mustEditBeforeResume(task)).toBe(true);
  });

  it("is rebuilt for a task refused before the reasons were saved", () => {
    const details = findHandoverGaps(draft({ description }), { ...READY, rescuerActs: false }).map((gap) => `- ${gap.detail}`);
    const task = rejected({ description, failureReason: `Not queued:\n${details.join("\n")}\nStop report: C:/x/stop.md` });

    expect(handoverGapsShownOf(task).map((gap) => [gap.code, gap.count])).toEqual([["no-proof", 2], ["rescuer-off", 1]]);
    expect(rejectionTextOf(task)).toContain("bật Task Rescue Worker");
  });

  it("lets a task resume when only a setting or the environment refused it", () => {
    const settings = rejected({ description, handoverGaps: findHandoverGaps(draft({ goal: { condition: "x", rounds: 1 } }), { ...READY, rescuerActs: false }) });

    expect(settings.handoverGaps?.map((gap) => gap.code)).toEqual(["rescuer-off"]);
    expect(mustEditBeforeResume(settings)).toBe(false);
  });

  it("says nothing about other stops", () => {
    expect(rejectionTextOf(draft({ stage: "failed", stopKind: "budget", description }))).toBeNull();
  });

  it("groups the proof commands that prove nothing", () => {
    const gaps: HandoverGap[] = findProofPlanGaps([
      { criterion: "a — Proof: x", command: "pnpm test", status: "passes", detail: "đã pass" },
      { criterion: "b", command: null, status: "none", detail: "chưa có lệnh" },
      { criterion: "c", command: "pnpm x", status: "fails", detail: "ok" },
    ]);

    expect(gaps.map((gap) => gap.reason)).toEqual(["1 tiêu chí chưa có lệnh nào để Agent Fleet tự kiểm", "1 tiêu chí có lệnh đã pass sẵn nên không chứng minh được gì"]);
  });
});
