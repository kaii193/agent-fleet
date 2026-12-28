import { criteriaOf, criteriaWithoutProof, followUpHeadingOf, reviewRoundOf } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { followUpTaskText } from "../src/fix-task-text.ts";
import { holdForFollowUp } from "../src/pr-reviewer.ts";
import { blockingPartOf, followUpsOf, lateRoundProblemOf, lateRoundVerdictOf } from "../src/review-findings.ts";

const FOLLOW_UP = "### 1. Rounding is wrong\n`src/price.ts:12`\n- Failure scenario: 0.1 + 0.2";
const MEANS = { checkCommands: ["pnpm test"], developerCommands: ["*"], changedFiles: ["src/cart.ts"], repositoryFiles: ["src/cart.ts"] };
const PULL_REQUEST = { number: 7, title: "Add a cart", url: "https://fake.invalid/pr/7", branch: "feat/cart", baseRef: "main", round: 3 };
const reportOf = (important: string, followUp: string, verdict = "clear") => `# Review\n\n## Important\n${important}\n\n## Follow-up\n${followUp}\n\nSummary: Ổn.\nVerdict: ${verdict}\n`;

describe("a late round report", () => {
  it("is clear only when nothing is written under Important", () => {
    for (const none of ["None", "None.", "- None", "", "Không có"]) expect(lateRoundVerdictOf(reportOf(none, FOLLOW_UP), "clear"), none).toBe("clear");
    for (const finding of ["### 1. Orders are lost\n`a.ts:1`", "- Orders are lost", "No order survives a cancel", "Không kiểm tra quyền khi xoá"]) expect(lateRoundVerdictOf(reportOf(finding, FOLLOW_UP), "clear"), finding).toBe("blocking");
  });

  it("keeps a blocking verdict, and stays without one when none was written", () => {
    expect(lateRoundVerdictOf(reportOf("None", "None"), "blocking")).toBe("blocking");
    expect(lateRoundVerdictOf(reportOf("None", "None"), null)).toBeNull();
  });

  it("reads each follow-up with its place, wherever the summary line is", () => {
    const expected = [{ title: "Rounding is wrong", locations: ["src/price.ts:12"], detail: "`src/price.ts:12`\n- Failure scenario: 0.1 + 0.2" }];
    expect(followUpsOf(reportOf("None", FOLLOW_UP))).toEqual(expected);
    expect(followUpsOf(`Summary: Ổn.\n${reportOf("None", FOLLOW_UP)}`)).toEqual(expected);
    expect(followUpsOf(reportOf("None", "None"))).toEqual([]);
  });

  it("keeps the follow-ups after a finding whose code block opens on the line of its label", () => {
    const finding = "### 1. Orders are lost\n`a.ts:1`\n\n**Bằng chứng:** ```\n## output\n```";
    expect(followUpsOf(reportOf(finding, FOLLOW_UP, "blocking"))).toMatchObject([{ title: "Rounding is wrong" }]);
    expect(lateRoundProblemOf(reportOf(finding, FOLLOW_UP, "blocking"))).toBeNull();
  });

  it("does not drop a follow-up written without a heading", () => {
    expect(followUpsOf(reportOf("None", "- Rounding is wrong in src/price.ts:12"))).toMatchObject([{ locations: ["src/price.ts:12"] }]);
  });

  it("reads both sections when their headings are numbered or bold", () => {
    const numbered = (important: string) => reportOf(important, FOLLOW_UP).replace("## Important", "## 1. Important").replace("## Follow-up", "## **2. Follow-up**");
    expect(lateRoundVerdictOf(numbered("### 1. Orders are lost\n`a.ts:1`"), "clear")).toBe("blocking");
    expect(lateRoundVerdictOf(numbered("None"), "clear")).toBe("clear");
    expect(followUpsOf(numbered("None"))).toMatchObject([{ title: "Rounding is wrong" }]);
    expect(blockingPartOf(numbered("None"))).not.toContain("Rounding");
  });

  it("has no verdict when it says clear and one of the two sections cannot be found", () => {
    const report = reportOf("None", FOLLOW_UP);
    const misnamed: Array<[string, string]> = [
      [report.replace("## Important", "### Important"), "## Important"],
      [report.replace("## Follow-up", "### Follow-up"), "## Follow-up"],
      [report.replace("## Follow-up", "## Deferred"), "## Follow-up"],
      [report.replace("## Follow-up", "```\n## Follow-up"), "## Follow-up"],
      ["Summary: Ổn.\nVerdict: clear\n", "## Important"],
    ];
    for (const [text, missing] of misnamed) {
      expect(lateRoundVerdictOf(text, "clear"), text).not.toBe("clear");
      expect(lateRoundProblemOf(text), text).toContain(missing);
    }
    expect(lateRoundProblemOf(report)).toBeNull();
    expect(lateRoundVerdictOf(report.replace("## Follow-up", "## Deferred"), "blocking")).toBe("blocking");
  });

  it("has no verdict when a section says None and then something else, or names a place outside its findings", () => {
    const unclear = [reportOf("None\n- Orders are lost in src/a.ts:1", "None"), reportOf("None", "None.\n\nRounding is wrong in src/price.ts:12"), reportOf("None", `- The list loads twice, src/orders.ts:40\n\n${FOLLOW_UP}`)];
    for (const text of unclear) {
      expect(lateRoundVerdictOf(text, "clear"), text).toBeNull();
      expect(lateRoundProblemOf(text), text).not.toBeNull();
    }
    for (const text of [reportOf("None\n\n---", "None\n\n---"), reportOf("---\nNone", `Two are left:\n\n${FOLLOW_UP}`)]) expect(lateRoundVerdictOf(text, "clear"), text).toBe("clear");
  });

  it("leaves the follow-ups out of what a fix task is asked", () => {
    const kept = blockingPartOf(reportOf("### 1. Orders are lost\n`a.ts:1`", FOLLOW_UP, "blocking"));
    expect(kept).toContain("Orders are lost");
    expect(kept).toContain("Verdict: blocking");
    expect(kept).not.toContain("Rounding");
  });
});

describe("the follow-up task", () => {
  const followUps = [{ title: "Rounding is wrong", locations: ["src/price.ts:12"], detail: "x".repeat(5_000) }];

  it("has one proven criterion per finding, also when the details are cut to fit", () => {
    const text = followUpTaskText({ ...PULL_REQUEST, followUps }, MEANS, 3_000);
    expect(text.length).toBeLessThanOrEqual(3_000);
    const criteria = criteriaOf(text);
    expect(criteria).toHaveLength(2);
    expect(criteria[0]).toContain("Rounding is wrong (src/price.ts:12)");
    expect(criteriaWithoutProof(criteria)).toEqual([]);
  });

  it("cannot be written for a finding without a file and line, or when the findings do not fit", () => {
    expect(() => followUpTaskText({ ...PULL_REQUEST, followUps: [{ title: "Rounding", locations: [], detail: "" }] }, MEANS, 20_000)).toThrow("không ghi file và dòng");
    expect(() => followUpTaskText({ ...PULL_REQUEST, followUps }, MEANS, 100)).toThrow("quá dài");
  });
});

describe("the round and the hold", () => {
  const blocked = (sha: string) => ({ sha, reportPath: null, summary: null, at: "" });

  it("counts the other commits a review blocked", () => {
    expect(reviewRoundOf({ headSha: "c" })).toBe(1);
    expect(reviewRoundOf({ headSha: "b", blockedReviews: [blocked("a"), blocked("b")] })).toBe(2);
    expect(reviewRoundOf({ headSha: "c", blockedReviews: [blocked("a"), blocked("b")] })).toBe(3);
  });

  it("says the findings became a task only when there is one", () => {
    expect(followUpHeadingOf({ followUpTaskId: "a" })).toBe("Chuyển thành task làm sau (không chặn merge)");
    expect(followUpHeadingOf({ followUpTaskId: null })).toContain("chưa có task");
    expect(followUpHeadingOf({ followUpTaskId: "a", followUpError: "no disk" })).toBe("Chưa tạo được task làm sau: no disk");
  });

  it("holds only a merge that every other gate allows, and warns the person who merges", () => {
    const facts = { followUpError: "no disk", followUps: [] };
    const forPerson = holdForFollowUp({ decision: "needs-human", reasons: ["old test"] }, facts);
    expect(forPerson).toMatchObject({ decision: "needs-human", reasons: ["old test", expect.stringContaining("no disk")] });
    expect(holdForFollowUp({ decision: "would-merge", reasons: [] }, facts).decision).toBe("needs-human");
    expect(holdForFollowUp({ decision: "blocked", reasons: ["CI"] }, facts)).toEqual({ decision: "blocked", reasons: ["CI"] });
    expect(holdForFollowUp({ decision: "would-merge", reasons: [] }, { followUpError: null }).decision).toBe("would-merge");
  });
});
