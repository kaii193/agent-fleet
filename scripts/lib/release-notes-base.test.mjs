import { describe, expect, it } from "vitest";
import { decideNotesBase } from "./release-plan.mjs";

const TAG_COMMIT = "abc1234567";
const newestTag = (version) => ({ version, commit: TAG_COMMIT });

describe("decideNotesBase", () => {
  it("starts at the newest tag when it equals the package version", () => {
    const base = decideNotesBase({ packageVersion: "0.3.0", newest: newestTag("0.3.0"), isNewestCommitLocal: true });
    expect(base).toEqual({ currentVersion: "0.3.0", sinceCommit: TAG_COMMIT });
  });

  it("starts at the newest tag when it is higher than the package version", () => {
    const base = decideNotesBase({ packageVersion: "0.3.0", newest: newestTag("0.3.4"), isNewestCommitLocal: true });
    expect(base).toEqual({ currentVersion: "0.3.4", sinceCommit: TAG_COMMIT });
  });

  it("starts at the last version change when the package version is higher than the newest tag", () => {
    const base = decideNotesBase({ packageVersion: "0.4.0", newest: newestTag("0.3.4"), isNewestCommitLocal: true });
    expect(base).toEqual({ currentVersion: "0.4.0", sinceCommit: null });
  });

  it.each([
    ["equal", "0.3.0"],
    ["higher", "0.3.4"],
  ])("starts at the last version change when the tag is %s but its commit is not available locally", (_name, tagVersion) => {
    const base = decideNotesBase({ packageVersion: "0.3.0", newest: newestTag(tagVersion), isNewestCommitLocal: false });
    expect(base).toEqual({ currentVersion: tagVersion, sinceCommit: null });
  });

  it("starts at the last version change when there is no tag", () => {
    const base = decideNotesBase({ packageVersion: "0.3.0", newest: null, isNewestCommitLocal: false });
    expect(base).toEqual({ currentVersion: "0.3.0", sinceCommit: null });
  });
});
