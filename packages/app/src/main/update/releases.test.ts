import { describe, expect, it } from "vitest";
import { compareVersions, pickNewestRelease, type GitHubRelease } from "./releases";

function release(tag: string, changes: Partial<GitHubRelease> = {}): GitHubRelease {
  return { tag_name: tag, draft: false, prerelease: false, body: `Notes of ${tag}`, assets: [], ...changes };
}

describe("pickNewestRelease", () => {
  it("returns the highest version, not the first one listed", () => {
    expect(pickNewestRelease([release("v0.1.72"), release("v0.1.100"), release("v0.1.99")], "0.1.71")).toEqual({ version: "0.1.100", notes: "Notes of v0.1.100", assets: [] });
  });

  it.each([
    ["the same version", [release("v0.1.71")]],
    ["older versions", [release("v0.1.70"), release("v0.0.99")]],
    ["a draft", [release("v0.1.72", { draft: true })]],
    ["a pre-release", [release("v0.1.72", { prerelease: true })]],
    ["tags that are not plain versions", [release("v0.1.72-beta.1"), release("0.1.72"), release("nightly")]],
    ["no release", []],
  ])("returns nothing for %s", (_name, releases) => {
    expect(pickNewestRelease(releases, "0.1.71")).toBeNull();
  });

  it("keeps a release whose checksum is missing, so updating can say why it stops", () => {
    const asset = { name: "Agent-Fleet-Setup-0.1.72.exe", size: 5, browser_download_url: "https://example.invalid/a" };
    expect(pickNewestRelease([release("v0.1.72", { assets: [asset] })], "0.1.71")?.assets).toEqual([{ name: asset.name, size: 5, digest: null, url: asset.browser_download_url }]);
  });
});

describe("compareVersions", () => {
  it("compares numbers, not text", () => {
    expect(compareVersions("0.1.100", "0.1.71")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("0.1.71", "0.1.71")).toBe(0);
  });
});
