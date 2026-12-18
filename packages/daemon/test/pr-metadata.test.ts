import { describe, expect, it } from "vitest";
import { metadataProblems, patternOf } from "../src/pr-metadata.ts";
import { requireVerification } from "../src/pr-reviewer.ts";

const MVP_RULES = {
  titlePattern: "^(feat|fix|docs|refactor|test|chore)(\\((web|ai-chat|pms)\\))?!?: [^A-Z].+$",
  branchPattern: "^(feat|fix|docs|refactor|test|chore)/.+",
  bodyPattern: "/(closes?|refs?|part of)\\s+#\\d+/i",
  protectedPaths: ["docs/architecture/openapi.yaml", "prisma/schema.prisma"],
  changeRequestFile: "CHANGE_REQUEST.md",
};

describe("metadataProblems", () => {
  it("passes a pull request that follows every rule", () => {
    expect(metadataProblems(MVP_RULES, { title: "fix(web): keep handover signing inside ai-mode routes", branch: "fix/handover-d312bf3f", body: "Refs #1385", changedFiles: ["apps/web/a.tsx"] })).toEqual([]);
  });

  it("names a title, branch and description that break the rules", () => {
    const problems = metadataProblems(MVP_RULES, { title: "feat(memory): Add notes", branch: "task/notes", body: "no issue", changedFiles: [] });
    expect(problems).toHaveLength(3);
    expect(problems[0]).toContain("title");
    expect(problems[1]).toContain("branch");
    expect(problems[2]).toContain("description");
  });

  it("reads a slashed pattern with flags", () => {
    expect(patternOf("/closes?\\s+#\\d+/i").test("CLOSES #4")).toBe(true);
    expect(patternOf("^feat/").test("FEAT/x")).toBe(false);
  });

  it("asks for a change request when a protected file changes", () => {
    const base = { title: "feat(pms): add field", branch: "feat/x", body: "Refs #1" };
    expect(metadataProblems(MVP_RULES, { ...base, changedFiles: ["prisma/schema.prisma"] })).toEqual([expect.stringContaining("CHANGE_REQUEST.md")]);
    expect(metadataProblems(MVP_RULES, { ...base, changedFiles: ["prisma/schema.prisma", "docs/CHANGE_REQUEST.md"] })).toEqual([]);
  });

  it("checks nothing a repository did not set", () => {
    expect(metadataProblems({ titlePattern: null, branchPattern: null, bodyPattern: null, protectedPaths: [], changeRequestFile: null }, { title: "x", branch: "y", body: "", changedFiles: ["a"] })).toEqual([]);
  });
});

describe("requireVerification", () => {
  const wouldMerge = { decision: "would-merge" as const, reasons: ["Would squash-merge into dev", "note"] };

  it("holds an Agent Fleet pull request whose task is not proven", () => {
    const decided = requireVerification(wouldMerge, false);
    expect(decided.decision).toBe("needs-human");
    expect(decided.reasons).toHaveLength(2);
  });

  it("merges a proven Agent Fleet pull request and a pull request a person opened", () => {
    expect(requireVerification(wouldMerge, true)).toBe(wouldMerge);
    expect(requireVerification(wouldMerge, null)).toBe(wouldMerge);
  });

  it("leaves every other decision alone", () => {
    const blocked = { decision: "blocked" as const, reasons: ["CI failing"] };
    expect(requireVerification(blocked, false)).toBe(blocked);
  });
});
