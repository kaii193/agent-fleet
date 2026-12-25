import { z } from "zod";
import { UpdateError } from "./update-error";

const REQUEST_TIMEOUT_MS = 15_000;
const USER_AGENT = "agent-fleet-app";
const VERSION_TAG = /^v(\d+\.\d+\.\d+)$/;

const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  body: z.string().nullish(),
  assets: z.array(z.object({ name: z.string(), size: z.number(), digest: z.string().nullish(), browser_download_url: z.string() })),
});

export interface ReleaseAsset {
  name: string;
  size: number;
  digest: string | null;
  url: string;
}

export interface Release {
  version: string;
  notes: string;
  assets: ReleaseAsset[];
}

export type GitHubRelease = z.infer<typeof releaseSchema>;

export async function fetchReleases(url: string): Promise<GitHubRelease[]> {
  const response = await fetch(url, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": USER_AGENT },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch((error: unknown) => {
    throw new UpdateError("Could not reach GitHub to check for updates. Check your internet connection, then try again.", { cause: error });
  });
  if (!response.ok) throw new UpdateError(`GitHub could not answer the update check (HTTP ${response.status}). Try again later.`);
  const body: unknown = await response.json().catch(() => null);
  const releases = z.array(releaseSchema).safeParse(body);
  if (!releases.success) throw new UpdateError("GitHub answered the update check with something the app does not understand. Try again later.", { cause: releases.error });
  return releases.data;
}

export function compareVersions(left: string, right: string): number {
  const rightParts = right.split(".").map(Number);
  const differences = left.split(".").map((part, index) => Number(part) - (rightParts[index] ?? 0));
  return differences.find((difference) => difference !== 0) ?? 0;
}

export function pickNewestRelease(releases: readonly GitHubRelease[], currentVersion: string): Release | null {
  const newer = releases.flatMap((release) => {
    const version = VERSION_TAG.exec(release.tag_name)?.[1];
    if (release.draft || release.prerelease || !version || compareVersions(version, currentVersion) <= 0) return [];
    const assets = release.assets.map(({ name, size, digest, browser_download_url: url }) => ({ name, size, digest: digest ?? null, url }));
    return [{ version, notes: release.body ?? "", assets }];
  });
  return newer.sort((left, right) => compareVersions(right.version, left.version))[0] ?? null;
}
