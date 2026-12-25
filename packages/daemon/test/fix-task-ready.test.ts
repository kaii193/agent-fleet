import type { HandoverGap, Task } from "@agent-fleet/shared";
import { criteriaOf, handoverGapsShownOf, mustEditBeforeResume, rejectionTextOf } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { conflictFixText, failureFixText, newTestFileFor } from "../src/fix-task-text.ts";
import { fixTaskInputOf } from "../src/fix-task-writer.ts";
import { findHandoverGaps, findProofPlanGaps } from "../src/handover-gate.ts";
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
  const means = { checkCommands: ["pnpm lint", "pnpm test"], developerCommands: ["*"], changedFiles: ["README.md", "src/cart.ts", "src/cart.test.ts"] };
  const failed = { ...PULL_REQUEST, failingChecks: ["test"], reviewSummary: null, log: "- not a criterion" };

  it.each(["failing-ci", "review-findings"] as const)("pass the first gate for %s", (problem) => {
    const description = failureFixText({ ...failed, problem }, means);

    expect(criteriaOf(description)).toHaveLength(2);
    expect(findHandoverGaps(draft({ description }), READY)).toEqual([]);
    expect(description).toContain("Proof: `test -f src/fix-pr-12.test.ts && pnpm test src/fix-pr-12.test.ts`");
  });

  it("pass the first gate for a conflict, with a command the developer may run", () => {
    const withGit = conflictFixText(PULL_REQUEST, "It conflicts.", means);
    const withoutGit = conflictFixText(PULL_REQUEST, "It conflicts.", { ...means, developerCommands: ["pnpm lint"] });

    expect(withGit).toContain("diff --check origin/main");
    expect(withoutGit).toContain("Proof: `pnpm lint`");
    for (const description of [withGit, withoutGit]) expect(findHandoverGaps(draft({ description }), READY)).toEqual([]);
  });

  it("still say how each criterion is proven when no command is allowed", () => {
    const description = failureFixText({ ...failed, problem: "failing-ci" }, { checkCommands: [], developerCommands: [], changedFiles: [] });

    expect(findHandoverGaps(draft({ description }), READY)).toEqual([]);
  });

  it.each([
    [["app/store.py"], "app/test_fix_pr_12.py"],
    [["web/a.tsx"], "web/fix-pr-12.test.ts"],
    [["web/a.spec.ts"], "web/fix-pr-12.spec.ts"],
    [["deploy/run.py", ".github/x.js", "docs/a.md"], null],
    [["app/[id]/page.tsx"], null],
  ])("name the new test of %j", (changedFiles, expected) => {
    expect(newTestFileFor(12, changedFiles)).toBe(expected);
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
