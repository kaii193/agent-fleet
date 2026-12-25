import { describe, expect, it } from "vitest";
import { buildReleasePlan, decideRelease, findPublishProblems, findReleaseProblems, isHigherVersion, isVersion, newestVersionTag, nextPatchOf, notesFrom, setVersionIn, stepsOfStage } from "./release-plan.mjs";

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

describe("stepsOfStage", () => {
  const plan = buildReleasePlan({ version: "0.1.72", notesPath: "notes.md" });

  it("builds without gh, commit or push", () => {
    expect(stepsOfStage(plan, "build").map((step) => step.id)).toEqual(["set-version", "install", "typecheck", "lint", "test", "package"]);
  });

  it("publishes without installing, commit or push", () => {
    expect(stepsOfStage(plan, "publish").map((step) => step.id)).toEqual(["draft", "compare", "publish"]);
  });
});

describe("newestVersionTag", () => {
  it("compares versions as numbers and ignores other tags", () => {
    const refs = [["a", "refs/tags/v0.1.9"], ["b", "refs/tags/v0.1.71"], ["c", "refs/tags/v9.0.0-beta"], ["d", "refs/tags/nightly"], ["e", "refs/tags/v0.1.8"]];
    expect(newestVersionTag(refs)).toEqual({ version: "0.1.71", commit: "b" });
  });

  it.each([
    ["after", [["tag-object", "refs/tags/v0.1.71"], ["commit", "refs/tags/v0.1.71^{}"]]],
    ["before", [["commit", "refs/tags/v0.1.71^{}"], ["tag-object", "refs/tags/v0.1.71"]]],
  ])("takes the commit of an annotated tag listed %s its object", (_name, refs) => {
    expect(newestVersionTag(refs)).toEqual({ version: "0.1.71", commit: "commit" });
  });

  it("returns null without a version tag", () => {
    expect(newestVersionTag([["d", "refs/tags/nightly"]])).toBeNull();
  });
});

describe("decideRelease", () => {
  const MERGED = { packageVersion: "0.1.71", newest: { version: "0.1.71", commit: "abc1234567" }, headTitle: "feat: better", isHeadReleased: false, isNewestInHead: true };

  it.each([
    ["one above the newest tag", {}, "0.1.72"],
    ["one above a tag ahead of the package", { newest: { version: "0.1.99", commit: "abc1234567" } }, "0.1.100"],
    ["the higher version of the package", { packageVersion: "0.2.0" }, "0.2.0"],
    ["the package's version without a tag", { newest: null, isNewestInHead: false }, "0.1.71"],
    ["the next number for an old release title", { headTitle: "chore(release): v0.1.71" }, "0.1.72"],
  ])("takes %s", (_name, changes, version) => {
    expect(decideRelease({ ...MERGED, ...changes })).toEqual({ version });
  });

  it.each([
    ["a commit that is already released", { isHeadReleased: true }, "already in v0.1.71"],
    ["an older commit than the newest release", { isHeadReleased: true, isNewestInHead: false }, "already in v0.1.71"],
    ["a release by hand that is still running", { packageVersion: "0.1.72", headTitle: "chore(release): v0.1.72" }, "by hand"],
  ])("skips %s", (_name, changes, reason) => {
    expect(decideRelease({ ...MERGED, ...changes }).skip).toContain(reason);
  });

  it("refuses a commit without the newest release in its history", () => {
    expect(decideRelease({ ...MERGED, isNewestInHead: false }).problem).toContain("not part of this commit's history");
  });
});

describe("findPublishProblems", () => {
  const BUILT = { built: { version: "0.1.72", commit: "abc", sha256: "123" }, head: "abc", installerSha256: "123", tagRefs: [["old", "refs/tags/v0.1.71"]] };

  it("accepts the installer the build stage recorded", () => {
    expect(findPublishProblems(BUILT)).toEqual([]);
  });

  it.each([
    ["another commit", { head: "def" }, "built from abc"],
    ["another installer", { installerSha256: "456" }, "sha256 is 456"],
    ["a version that is taken", { tagRefs: [["old", "refs/tags/v0.1.72"]] }, "already on origin"],
    ["a version below the newest", { tagRefs: [["old", "refs/tags/v0.1.73"]] }, "not higher"],
  ])("refuses %s", (_name, changes, reason) => {
    const problems = findPublishProblems({ ...BUILT, ...changes });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(reason);
  });
});

describe("versions and notes", () => {
  it.each(["../../evil", "1.2", "1.2.3\n", "v1.2.3", undefined, 1])("does not take %j as a version", (value) => {
    expect(isVersion(value)).toBe(false);
  });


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
