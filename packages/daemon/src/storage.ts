import type { Dirent } from "node:fs";
import { readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export interface StorageSizes {
  dataDir: string;
  runLogBytes: number;
  taskFileBytes: number;
  sweepReportBytes: number;
  sweepReportCount: number;
  daemonLogBytes: number;
}

export interface StorageFiles {
  sizes(): Promise<StorageSizes>;
  removeRunFiles(runId: string): Promise<void>;
  removeTaskFiles(taskId: string): Promise<void>;
  clearSweepReports(): Promise<number>;
  clearDaemonLog(): Promise<void>;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function listEntries(directory: string): Promise<Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isMissing(error)) return [];
    throw error;
  }
}

async function sizeOfFile(path: string): Promise<number> {
  try {
    return (await stat(path)).size;
  } catch (error) {
    if (isMissing(error)) return 0;
    throw error;
  }
}

async function sizeOfDirectory(directory: string): Promise<number> {
  let total = 0;
  for (const entry of await listEntries(directory)) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) total += await sizeOfDirectory(path);
    else if (entry.isFile()) total += await sizeOfFile(path);
  }
  return total;
}

export class DataDirectoryStorage implements StorageFiles {
  private readonly dataDir: string;
  private readonly runLogDir: string;
  private readonly runContextDir: string;
  private readonly tasksDir: string;
  private readonly sweepsDir: string;
  private readonly daemonLogPath: string;

  constructor(paths: { dataDir: string; runLogDir: string; runContextDir: string; tasksDir: string; sweepsDir: string; daemonLogPath: string }) {
    this.dataDir = paths.dataDir;
    this.runLogDir = paths.runLogDir;
    this.runContextDir = paths.runContextDir;
    this.tasksDir = paths.tasksDir;
    this.sweepsDir = paths.sweepsDir;
    this.daemonLogPath = paths.daemonLogPath;
  }

  async sizes(): Promise<StorageSizes> {
    const sweepReports = (await listEntries(this.sweepsDir)).filter((entry) => entry.isFile() && entry.name.endsWith(".md"));
    return {
      dataDir: this.dataDir,
      runLogBytes: (await sizeOfDirectory(this.runLogDir)) + (await sizeOfDirectory(this.runContextDir)),
      taskFileBytes: await sizeOfDirectory(this.tasksDir),
      sweepReportBytes: await sizeOfDirectory(this.sweepsDir),
      sweepReportCount: sweepReports.length,
      daemonLogBytes: await sizeOfFile(this.daemonLogPath),
    };
  }

  async removeRunFiles(runId: string): Promise<void> {
    await rm(join(this.runLogDir, `${runId}.jsonl`), { force: true });
    await rm(join(this.runContextDir, `${runId}.context.md`), { force: true });
  }

  async removeTaskFiles(taskId: string): Promise<void> {
    await rm(join(this.tasksDir, taskId), { recursive: true, force: true });
  }

  async clearSweepReports(): Promise<number> {
    const reports = (await listEntries(this.sweepsDir)).filter((entry) => entry.isFile() && entry.name.endsWith(".md"));
    for (const report of reports) await rm(join(this.sweepsDir, report.name), { force: true });
    return reports.length;
  }

  async clearDaemonLog(): Promise<void> {
    await writeFile(this.daemonLogPath, "", "utf8");
  }
}
