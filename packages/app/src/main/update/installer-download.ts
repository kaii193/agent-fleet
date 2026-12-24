import { createHash } from "node:crypto";
import { mkdir, open, rename, rm, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { sha256Of } from "./file-hash";
import type { Release, ReleaseAsset } from "./releases";
import { throwIfCancelled, UpdateCancelledError, UpdateError } from "./update-error";
import { installerNameOf, type UpdateSource } from "./update-source";

const DIGEST = /^sha256:([0-9a-f]{64})$/;
const MAX_INSTALLER_BYTES = 500 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const STALL_TIMEOUT_MS = 60_000;
const PROGRESS_INTERVAL_MS = 250;
const USER_AGENT = "agent-fleet-app";
const STOPPED_EARLY = "The update was not installed: the download stopped before it finished.";
const WRONG_SIZE = "The update was not installed: the downloaded file has the wrong size.";
const WRONG_CHECKSUM = "The update was not installed: the downloaded file does not match the published checksum.";

export interface InstallerFile {
  path: string;
  size: number;
  sha256: string;
}

export interface DownloadRequest {
  release: Release;
  source: Pick<UpdateSource, "downloadUrlOf" | "isDownloadAllowedFrom">;
  directory: string;
  signal: AbortSignal;
  onProgress: (percent: number) => void;
  stallTimeoutMs?: number;
}

function requireAsset(release: Release, expectedUrl: string): ReleaseAsset & { sha256: string } {
  const name = installerNameOf(release.version);
  const asset = release.assets.find((candidate) => candidate.name === name);
  if (!asset) throw new UpdateError(`Version ${release.version} has no installer on GitHub yet. Try again later.`);
  if (asset.url !== expectedUrl) throw new UpdateError("The update was not installed: GitHub pointed to an unexpected download address.");
  const sha256 = DIGEST.exec(asset.digest ?? "")?.[1];
  if (!sha256) throw new UpdateError("The update was not installed: GitHub did not publish a checksum for this file.");
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_INSTALLER_BYTES) throw new UpdateError("The update was not installed: GitHub published a file size that cannot be right.");
  return { ...asset, sha256 };
}

async function openDownload(url: string, source: DownloadRequest["source"], signal: AbortSignal): Promise<Response> {
  let target = new URL(url);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (!source.isDownloadAllowedFrom(target)) throw new UpdateError("The update was not installed: the download was sent to an address outside GitHub.");
    const response = await fetch(target, { redirect: "manual", headers: { "User-Agent": USER_AGENT }, signal });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      target = new URL(location, target);
      continue;
    }
    if (!response.ok) throw new UpdateError(`The update was not installed: GitHub could not send the file (HTTP ${response.status}).`);
    return response;
  }
  throw new UpdateError("The update was not installed: the download was redirected too many times.");
}

async function writeVerifiedBody(response: Response, file: FileHandle, asset: { size: number; sha256: string }, onChunk: (received: number) => void): Promise<void> {
  if (!response.body) throw new UpdateError(STOPPED_EARLY);
  const hash = createHash("sha256");
  let received = 0;
  for await (const chunk of response.body) {
    received += chunk.byteLength;
    if (received > asset.size) throw new UpdateError(WRONG_SIZE);
    hash.update(chunk);
    await file.writeFile(chunk);
    onChunk(received);
  }
  if (received !== asset.size) throw new UpdateError(WRONG_SIZE);
  if (hash.digest("hex") !== asset.sha256) throw new UpdateError(WRONG_CHECKSUM);
}

function createProgressReporter(size: number, onProgress: (percent: number) => void): (received: number) => void {
  let reportedAt = 0;
  return (received) => {
    const now = Date.now();
    if (now - reportedAt < PROGRESS_INTERVAL_MS && received < size) return;
    reportedAt = now;
    onProgress(Math.floor((received / size) * 100));
  };
}

export async function downloadInstaller({ release, source, directory, signal, onProgress, stallTimeoutMs = STALL_TIMEOUT_MS }: DownloadRequest): Promise<InstallerFile> {
  const url = source.downloadUrlOf(release.version);
  const asset = requireAsset(release, url);
  throwIfCancelled(signal);
  await mkdir(directory, { recursive: true });
  const path = join(directory, asset.name);
  const partialPath = `${path}.partial`;
  const stall = new AbortController();
  const stallTimer = setTimeout(() => stall.abort(), stallTimeoutMs);
  const reportProgress = createProgressReporter(asset.size, onProgress);
  try {
    const response = await openDownload(url, source, AbortSignal.any([signal, stall.signal]));
    const file = await open(partialPath, "w");
    try {
      await writeVerifiedBody(response, file, asset, (received) => {
        stallTimer.refresh();
        reportProgress(received);
      });
    } finally {
      await file.close();
    }
    throwIfCancelled(signal);
    await rename(partialPath, path);
    return { path, size: asset.size, sha256: asset.sha256 };
  } catch (error) {
    await rm(partialPath, { force: true });
    if (signal.aborted) throw new UpdateCancelledError("The update was cancelled", { cause: error });
    if (error instanceof UpdateError) throw error;
    throw new UpdateError(isDiskError(error) ? "The update was not installed: the downloaded file could not be saved on this computer." : STOPPED_EARLY, { cause: error });
  } finally {
    clearTimeout(stallTimer);
  }
}

function isDiskError(error: unknown): boolean {
  return error instanceof Error && "syscall" in error && "path" in error;
}

export async function verifyInstaller({ path, size, sha256 }: InstallerFile): Promise<void> {
  const isIntact = await stat(path)
    .then(async (found) => found.size === size && (await sha256Of(path)) === sha256)
    .catch(() => false);
  if (isIntact) return;
  await rm(path, { force: true });
  throw new UpdateError("The update was not installed: the downloaded file changed after it was checked.");
}
