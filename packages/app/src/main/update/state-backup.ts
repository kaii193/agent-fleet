import { constants } from "node:fs";
import { copyFile, readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { sha256Of } from "./file-hash";
import { UpdateError } from "./update-error";

const KEPT_BACKUPS = 5;
const BACKUP_SUFFIX = /^\.before-update-\d+\.\d+\.\d+-to-\d+\.\d+\.\d+-(\d{17})\.bak$/;

export interface BackupRequest {
  statePath: string;
  from: string;
  to: string;
  now: Date;
  reportError: (message: string, error: unknown) => void;
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function timestampOf(fileName: string, stateName: string): string | null {
  if (!fileName.startsWith(stateName)) return null;
  return BACKUP_SUFFIX.exec(fileName.slice(stateName.length))?.[1] ?? null;
}

async function pruneBackups(statePath: string): Promise<void> {
  const directory = dirname(statePath);
  const backups = (await readdir(directory)).flatMap((name) => {
    const timestamp = timestampOf(name, basename(statePath));
    return timestamp ? [{ name, timestamp }] : [];
  });
  const outdated = backups.sort((left, right) => right.timestamp.localeCompare(left.timestamp)).slice(KEPT_BACKUPS);
  for (const { name } of outdated) await rm(join(directory, name));
}

async function copyExactly(statePath: string, backupPath: string): Promise<boolean> {
  try {
    await copyFile(statePath, backupPath, constants.COPYFILE_EXCL);
  } catch (error) {
    if (isMissingFile(error)) return false;
    throw error;
  }
  const [original, copy] = await Promise.all([sha256Of(statePath), sha256Of(backupPath)]);
  if (original === copy) return true;
  await rm(backupPath, { force: true });
  throw new Error(`${backupPath} differs from ${statePath}`);
}

export async function backUpState({ statePath, from, to, now, reportError }: BackupRequest): Promise<string | null> {
  const timestamp = now.toISOString().replace(/\D/g, "");
  const backupPath = `${statePath}.before-update-${from}-to-${to}-${timestamp}.bak`;
  const isCopied = await copyExactly(statePath, backupPath).catch((error: unknown) => {
    throw new UpdateError("The update was not installed: your tasks could not be backed up first. Check that the disk has free space, then try again.", { cause: error });
  });
  if (!isCopied) return null;
  await pruneBackups(statePath).catch((error: unknown) => reportError("Old update backups could not be removed", error));
  return backupPath;
}
