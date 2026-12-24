import { describe, expect, it } from "vitest";
import { readUpdateSource } from "./update-source";

const TEST_ENVIRONMENT = {
  AGENT_FLEET_DATA_DIR: "C:/temp/data",
  AGENT_FLEET_PIPE: "test-pipe",
  AGENT_FLEET_UPDATE_TEST_API: "http://127.0.0.1:4000/releases",
  AGENT_FLEET_UPDATE_TEST_INSTALLER: "C:/temp/fake-installer.mjs",
  AGENT_FLEET_UPDATE_TEST_VERSION: "1.0.0",
};
const GITHUB_API = "https://api.github.com/repos/kaii193/agent-fleet/releases?per_page=30";

describe("readUpdateSource", () => {
  it("ignores every test setting in the installed app", () => {
    const source = readUpdateSource({ isPackaged: true, appVersion: "0.1.71", environment: TEST_ENVIRONMENT });
    expect(source).toMatchObject({ releasesUrl: GITHUB_API, currentVersion: "0.1.71", canInstall: true, installerScript: null });
    expect(source.downloadUrlOf("0.1.72")).toBe("https://github.com/kaii193/agent-fleet/releases/download/v0.1.72/Agent-Fleet-Setup-0.1.72.exe");
  });

  it("uses the test settings from source when the data folder and the pipe are separate", () => {
    const source = readUpdateSource({ isPackaged: false, appVersion: "0.1.71", environment: TEST_ENVIRONMENT });
    expect(source).toMatchObject({ releasesUrl: "http://127.0.0.1:4000/releases", currentVersion: "1.0.0", canInstall: true });
  });

  it.each([
    ["the data folder is not separate", { AGENT_FLEET_DATA_DIR: undefined }],
    ["the pipe is not separate", { AGENT_FLEET_PIPE: undefined }],
    ["the test server is not on this computer", { AGENT_FLEET_UPDATE_TEST_API: "http://example.com/releases" }],
  ])("ignores the test settings when %s", (_name, changes) => {
    const source = readUpdateSource({ isPackaged: false, appVersion: "0.1.71", environment: { ...TEST_ENVIRONMENT, ...changes } });
    expect(source).toMatchObject({ releasesUrl: GITHUB_API, currentVersion: "0.1.71", canInstall: false, installerScript: null });
  });

  it.each([
    ["https://github.com/a", true],
    ["https://release-assets.githubusercontent.com/a", true],
    ["http://github.com/a", false],
    ["https://github.com.example.com/a", false],
    ["https://evilgithubusercontent.com/a", false],
    ["http://127.0.0.1/a", false],
  ])("decides whether the installed app may download from %s: %s", (url, isAllowed) => {
    const source = readUpdateSource({ isPackaged: true, appVersion: "0.1.71", environment: TEST_ENVIRONMENT });
    expect(source.isDownloadAllowedFrom(new URL(url))).toBe(isAllowed);
  });
});
