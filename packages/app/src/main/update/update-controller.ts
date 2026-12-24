import type { UpdateReadiness } from "@agent-fleet/shared";
import type { UpdateMode, UpdateStatus } from "../../ipc-contract";
import type { InstallerFile } from "./installer-download";
import type { PendingUpdateFile } from "./pending-update";
import type { Release } from "./releases";
import { throwIfCancelled, UpdateCancelledError, UpdateError } from "./update-error";

export const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
export const HOLD_RENEWAL_MS = 2_000;

export interface UpdateDaemon {
  holdNewWork(isHeld: boolean): Promise<UpdateReadiness | null>;
  getReadiness(): Promise<UpdateReadiness | null>;
  stop(daemonPid: number): Promise<boolean>;
  recover(): Promise<void>;
}

export interface UpdateControllerDependencies {
  currentVersion: string;
  canInstall: boolean;
  daemon: UpdateDaemon;
  pending: Pick<PendingUpdateFile, "read" | "write" | "clear">;
  findNewestRelease(): Promise<Release | null>;
  download(release: Release, signal: AbortSignal, onProgress: (percent: number) => void): Promise<InstallerFile>;
  verify(installer: InstallerFile): Promise<void>;
  backUpState(from: string, to: string): Promise<unknown>;
  startInstaller(path: string): Promise<void>;
  installerPathOf(version: string): string;
  removeDownloads(): Promise<void>;
  quit(): void;
  onStatus(status: UpdateStatus): void;
  reportError(message: string, error: unknown): void;
}

function describe(error: unknown): string {
  return error instanceof UpdateError ? error.message : `The update was not installed: ${error instanceof Error ? error.message : String(error)}`;
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish);
    if (signal.aborted) finish();
  });
}

export class UpdateController {
  private readonly deps: UpdateControllerDependencies;
  private status: UpdateStatus;
  private newest: Release | null = null;
  private checking: Promise<void> | null = null;
  private updating: Promise<void> | null = null;
  private cancellation = new AbortController();
  private holdCalls: Promise<unknown> = Promise.resolve();
  private renewal: ReturnType<typeof setInterval> | null = null;
  private isHolding = false;

  constructor(deps: UpdateControllerDependencies) {
    this.deps = deps;
    this.status = { currentVersion: deps.currentVersion, canInstall: deps.canInstall, latest: null, phase: "idle", progressPercent: 0, waitingFor: null, error: null, notice: null };
  }

  getStatus(): UpdateStatus {
    return this.status;
  }

  isInstalling(): boolean {
    return this.status.phase === "installing";
  }

  async reportPreviousUpdate(): Promise<void> {
    const update = await this.deps.pending.read();
    if (!update) return;
    await this.deps.pending.clear();
    if (this.deps.currentVersion === update.from) {
      this.patch({ notice: { isError: true, message: `The update to ${update.to} did not finish. You still have ${update.from}. You can run the installer yourself: ${this.deps.installerPathOf(update.to)}` } });
      return;
    }
    if (this.deps.currentVersion === update.to) this.patch({ notice: { isError: false, message: `Updated to ${update.to}` } });
    await this.deps.removeDownloads().catch((error: unknown) => this.deps.reportError("The used installer could not be removed", error));
  }

  dismissNotice(): void {
    this.patch({ notice: null });
  }

  startChecking(): void {
    const checkQuietly = () => void this.check().catch((error: unknown) => this.deps.reportError("Checking for updates failed", error));
    checkQuietly();
    setInterval(checkQuietly, UPDATE_CHECK_INTERVAL_MS).unref();
  }

  async check(): Promise<UpdateStatus> {
    if (this.updating) return this.status;
    this.checking ??= this.findNewest().finally(() => {
      this.checking = null;
    });
    await this.checking;
    return this.status;
  }

  start(version: string, mode: UpdateMode): void {
    if (!this.deps.canInstall) throw new UpdateError("This app runs from source. Run `git pull`, then start it again.");
    if (this.updating) throw new UpdateError("An update is already in progress");
    const release = this.newest;
    if (!release || release.version !== version) throw new UpdateError(`Version ${version} is no longer the newest one. Check for updates again.`);
    this.cancellation = new AbortController();
    this.patch({ phase: "downloading", progressPercent: 0, waitingFor: null, error: null });
    this.updating = this.update(release, mode, this.cancellation.signal).finally(() => {
      this.updating = null;
    });
  }

  async cancel(): Promise<void> {
    if (this.isInstalling()) return;
    this.cancellation.abort();
    await this.updating;
  }

  private async findNewest(): Promise<void> {
    const release = await this.deps.findNewestRelease();
    if (this.updating) return;
    this.newest = release;
    const isSameVersion = release?.version === this.status.latest?.version;
    this.patch({ latest: release && { version: release.version, notes: release.notes }, ...(isSameVersion ? {} : { error: null }) });
  }

  private async update(release: Release, mode: UpdateMode, signal: AbortSignal): Promise<void> {
    try {
      await this.assertDaemonSupportsUpdates();
      throwIfCancelled(signal);
      if (mode === "when-idle") await this.keepHolding();
      const installer = await this.deps.download(release, signal, (progressPercent) => this.patch({ progressPercent }));
      if (mode === "when-idle") await this.waitUntilIdle(signal);
      throwIfCancelled(signal);
      this.patch({ phase: "installing", waitingFor: null });
      await this.install(release, installer);
      this.stopRenewing();
      this.deps.quit();
    } catch (error) {
      await this.recover(error);
    }
  }

  private async assertDaemonSupportsUpdates(): Promise<void> {
    try {
      await this.deps.daemon.getReadiness();
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith("Unknown method")) throw error;
      throw new UpdateError("The running daemon is older than this app. Restart the daemon in the Agents tab, then update again.", { cause: error });
    }
  }

  private async install(release: Release, installer: InstallerFile): Promise<void> {
    const readiness = await this.hold(true);
    if (readiness && !(await this.deps.daemon.stop(readiness.daemonPid))) {
      throw new UpdateError("The update was not installed: the daemon did not stop. Your agents can keep working; try again later.");
    }
    this.stopRenewing();
    await this.deps.backUpState(this.deps.currentVersion, release.version);
    await this.deps.verify(installer);
    await this.deps.pending.write({ from: this.deps.currentVersion, to: release.version });
    await this.deps.startInstaller(installer.path);
  }

  private async recover(cause: unknown): Promise<void> {
    const isCancelled = cause instanceof UpdateCancelledError;
    if (!isCancelled) this.deps.reportError("The update failed", cause);
    if (this.isInstalling()) {
      await this.attempt("The update marker could not be removed", () => this.deps.pending.clear());
      await this.attempt("The daemon could not be started again", () => this.deps.daemon.recover());
    }
    await this.attempt("The queue could not be released; it starts again by itself within 30 seconds", () => this.releaseHold());
    this.patch({ phase: "idle", waitingFor: null, error: isCancelled ? null : describe(cause) });
  }

  private async attempt(failureMessage: string, action: () => Promise<unknown>): Promise<void> {
    try {
      await action();
    } catch (error) {
      this.deps.reportError(failureMessage, error);
    }
  }

  private async waitUntilIdle(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const readiness = await this.hold(true);
      if (!readiness || readiness.isIdle) return;
      if (signal.aborted) return;
      this.patch({ phase: "waiting", waitingFor: { runningTasks: readiness.runningTasks, otherRuns: readiness.otherRuns } });
      await delay(HOLD_RENEWAL_MS, signal);
    }
  }

  private async keepHolding(): Promise<void> {
    await this.hold(true);
    this.renewal = setInterval(() => {
      this.hold(true).catch((error: unknown) => this.deps.reportError("The queue could not be held for the update", error));
    }, HOLD_RENEWAL_MS);
  }

  private hold(isHeld: boolean): Promise<UpdateReadiness | null> {
    this.isHolding = isHeld;
    const call = this.holdCalls.then(() => (this.isHolding === isHeld ? this.deps.daemon.holdNewWork(isHeld) : null));
    this.holdCalls = call.catch(() => undefined);
    return call;
  }

  private stopRenewing(): void {
    if (this.renewal) clearInterval(this.renewal);
    this.renewal = null;
  }

  private async releaseHold(): Promise<void> {
    this.stopRenewing();
    if (this.isHolding) await this.hold(false);
  }

  private patch(changes: Partial<UpdateStatus>): void {
    this.status = { ...this.status, ...changes };
    this.deps.onStatus(this.status);
  }
}
