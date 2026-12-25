import { describe, expect, it } from "vitest";
import { findTakenVersionProblems } from "./release-plan.mjs";

const tagRefsOf = (...versions) => versions.map((version) => ["abc1234567", `refs/tags/v${version}`]);

describe("findTakenVersionProblems", () => {
  it("refuses a version that is already tagged", () => {
    const problems = findTakenVersionProblems({ version: "0.3.1", tagRefs: tagRefsOf("0.3.0", "0.3.1") });
    expect(problems).toEqual(["The tag v0.3.1 is already on origin."]);
  });

  it("refuses a free version that is no longer higher than every released version", () => {
    const problems = findTakenVersionProblems({ version: "0.3.1", tagRefs: tagRefsOf("0.3.2", "0.3.0") });
    expect(problems).toEqual(["Version 0.3.1 is not higher than the newest release 0.3.2."]);
  });

  it("accepts a version that is free and the highest", () => {
    expect(findTakenVersionProblems({ version: "0.3.10", tagRefs: tagRefsOf("0.3.0", "0.3.9") })).toEqual([]);
  });
});
