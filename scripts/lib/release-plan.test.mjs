import { describe, expect, it } from "vitest";
import { buildReleasePlan, findReleaseProblems, isHigherVersion, nextPatchOf, notesFrom, setVersionIn } from "./release-plan.mjs";

const READY = { status: "", branch: "master", head: "abc1234567", remoteMaster: "abc1234567", remoteTags: ["v0.1.70"], version: "0.1.72", currentVersion: "0.1.71", notes: "- feat: better" };

describe("findReleaseProblems", () => {
  it("accepts a clean, latest master with a new version", () => {
    expect(findReleaseProblems(READY)).toEqual([]);
  });

  it.each([
    ["changed files", { status: " M README.md" }, "README.md"],
    ["another branch", { branch: "feat/x" }, "not on master"],
    ["an outdated master", { remoteMaster: "def7654321" }, "not the latest master"],
    ["no master on origin", { remoteMaster: null }, "no master branch"],
    ["the same version", { version: "0.1.71" }, "not higher"],
    ["a lower version", { version: "0.1.9" }, "not higher"],
    ["a version that is not three numbers", { version: "1.0" }, "not a version"],
    ["an existing tag", { remoteTags: ["v0.1.72"] }, "already on origin"],
    ["empty notes", { notes: "\n" }, "nothing to say"],
  ])("refuses %s", (_name, changes, reason) => {
    const problems = findReleaseProblems({ ...READY, ...changes });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(reason);
  });
});

describe("buildReleasePlan", () => {
  it("publishes only after the draft's file was compared", () => {
    const plan = buildReleasePlan({ version: "0.1.72", notesPath: "notes.md" });
    expect(plan.map((step) => step.id)).toEqual(["set-version", "install", "typecheck", "lint", "test", "package", "commit", "push", "draft", "compare", "publish"]);
    expect(plan.find((step) => step.id === "draft").command).toEqual(["gh", "release", "create", "v0.1.72", "packages/app/dist/Agent-Fleet-Setup-0.1.72.exe", "--draft", "--target", "<commit>", "--title", "v0.1.72", "--notes-file", "notes.md"]);
  });
});

describe("versions and notes", () => {
  it("raises the patch number", () => {
    expect(nextPatchOf("0.1.99")).toBe("0.1.100");
    expect(isHigherVersion("0.1.100", "0.1.99")).toBe(true);
  });

  it("lists each commit title once", () => {
    expect(notesFrom(["feat: a", "fix: b", "feat: a"])).toBe("- feat: a\n- fix: b");
  });

  it("changes only the version of the package", () => {
    expect(setVersionIn('{\n  "name": "a",\n  "version": "0.1.71",\n  "main": "x"\n}\n', "0.1.72")).toBe('{\n  "name": "a",\n  "version": "0.1.72",\n  "main": "x"\n}\n');
  });
});
