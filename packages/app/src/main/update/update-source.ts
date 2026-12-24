const REPOSITORY = "kaii193/agent-fleet";
const RELEASES_URL = `https://api.github.com/repos/${REPOSITORY}/releases?per_page=30`;
const DOWNLOADS_URL = `https://github.com/${REPOSITORY}/releases/download`;
const GITHUB_HOST = "github.com";
const GITHUB_FILES_SUFFIX = ".githubusercontent.com";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost"]);

export interface UpdateSource {
  releasesUrl: string;
  currentVersion: string;
  canInstall: boolean;
  installerScript: string | null;
  downloadUrlOf(version: string): string;
  isDownloadAllowedFrom(url: URL): boolean;
}

export interface UpdateSourceInput {
  isPackaged: boolean;
  appVersion: string;
  environment: Readonly<Record<string, string | undefined>>;
}

export function installerNameOf(version: string): string {
  return `Agent-Fleet-Setup-${version}.exe`;
}

function isGitHubDownload(url: URL): boolean {
  return url.protocol === "https:" && url.port === "" && (url.hostname === GITHUB_HOST || url.hostname.endsWith(GITHUB_FILES_SUFFIX));
}

function readLoopbackUrl(value: string | undefined): URL | null {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) ? url : null;
}

export function readUpdateSource({ isPackaged, appVersion, environment }: UpdateSourceInput): UpdateSource {
  const gitHub: UpdateSource = {
    releasesUrl: RELEASES_URL,
    currentVersion: appVersion,
    canInstall: isPackaged,
    installerScript: null,
    downloadUrlOf: (version) => `${DOWNLOADS_URL}/v${version}/${installerNameOf(version)}`,
    isDownloadAllowedFrom: isGitHubDownload,
  };
  const isIsolatedTest = !isPackaged && Boolean(environment["AGENT_FLEET_DATA_DIR"]) && Boolean(environment["AGENT_FLEET_PIPE"]);
  if (!isIsolatedTest) return gitHub;

  const testServer = readLoopbackUrl(environment["AGENT_FLEET_UPDATE_TEST_API"]);
  if (!testServer) return gitHub;
  const installerScript = environment["AGENT_FLEET_UPDATE_TEST_INSTALLER"] ?? null;
  return {
    releasesUrl: testServer.href,
    currentVersion: environment["AGENT_FLEET_UPDATE_TEST_VERSION"] ?? appVersion,
    canInstall: installerScript !== null,
    installerScript,
    downloadUrlOf: (version) => `${testServer.origin}/download/v${version}/${installerNameOf(version)}`,
    isDownloadAllowedFrom: (url) => url.origin === testServer.origin,
  };
}
