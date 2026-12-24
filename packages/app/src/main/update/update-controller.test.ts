import type { UpdateReadiness } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpdateStatus } from "../../ipc-contract";
import type { PendingUpdate } from "./pending-update";
import type { Release } from "./releases";
import { HOLD_RENEWAL_MS, UPDATE_CHECK_INTERVAL_MS, UpdateController, type UpdateControllerDependencies } from "./update-controller";
import { UpdateCancelledError, UpdateError } from "./update-error";

const RELEASE: Release = { version: "1.0.1", notes: "Better", assets: [] };
const IDLE: UpdateReadiness = { daemonPid: 42, isHoldingNewWork: true, runningTasks: 0, otherRuns: 0, isIdle: true };
const BUSY: UpdateReadiness = { ...IDLE, runningTasks: 2, isIdle: false };
const ORDER = ["download", "stop 42", "back up", "verify", "write marker", "start installer", "quit"];

function createUpdate(overrides: Partial<UpdateControllerDependencies> = {}) {
  const calls: string[] = [];
  const statuses: UpdateStatus[] = [];
  const daemonState = { readiness: IDLE as UpdateReadiness | null, isHeld: false, stops: true };
  const marker = { value: null as PendingUpdate | null };
  const record = <T>(name: string, value: T) => {
    calls.push(name);
    return value;
  };
  const deps: UpdateControllerDependencies = {
    currentVersion: "1.0.0",
    canInstall: true,
    daemon: {
      getReadiness: async () => daemonState.readiness,
      holdNewWork: async (isHeld) => {
        daemonState.isHeld = isHeld;
        return daemonState.readiness;
      },
      stop: async (pid) => record(`stop ${pid}`, daemonState.stops),
      recover: async () => record("start daemon", undefined),
    },
    pending: {
      read: async () => marker.value,
      write: async (update) => {
        marker.value = record("write marker", update);
      },
      clear: async () => {
        marker.value = null;
      },
    },
    findNewestRelease: async () => RELEASE,
    download: async () => record("download", { path: "setup.exe", size: 1, sha256: "a" }),
    verify: async () => record("verify", undefined),
    backUpState: async () => record("back up", undefined),
    startInstaller: async () => record("start installer", undefined),
    installerPathOf: (version) => `C:/updates/${version}.exe`,
    removeDownloads: async () => record("remove downloads", undefined),
    quit: () => record("quit", undefined),
    onStatus: (status) => void statuses.push(status),
    reportError: () => undefined,
    ...overrides,
  };
  return { controller: new UpdateController(deps), calls, statuses, daemonState, marker };
}

const waitForCancel = (_release: Release, signal: AbortSignal) =>
  new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(new UpdateCancelledError("cancelled"))));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

describe("installing an update", () => {
  it.each(["when-idle", "now"] as const)("does every step in order, once, when nothing runs (%s)", async (mode) => {
    const { controller, calls, marker } = createUpdate();
    await controller.check();
    controller.start("1.0.1", mode);
    await vi.advanceTimersByTimeAsync(HOLD_RENEWAL_MS * 5);
    expect(calls).toEqual(ORDER);
    expect(marker.value).toEqual({ from: "1.0.0", to: "1.0.1" });
  });

  it("holds the queue and waits for running work, then installs", async () => {
    const { controller, calls, daemonState } = createUpdate();
    daemonState.readiness = BUSY;
    await controller.check();
    controller.start("1.0.1", "when-idle");
    await vi.advanceTimersByTimeAsync(HOLD_RENEWAL_MS * 10);
    expect(controller.getStatus()).toMatchObject({ phase: "waiting", waitingFor: { runningTasks: 2, otherRuns: 0 } });
    expect(daemonState.isHeld).toBe(true);
    expect(calls).toEqual(["download"]);

    daemonState.readiness = IDLE;
    await vi.advanceTimersByTimeAsync(HOLD_RENEWAL_MS);
    expect(calls).toEqual(ORDER);
  });

  it("does not wait for running work when updating now", async () => {
    const { controller, calls, daemonState } = createUpdate();
    daemonState.readiness = BUSY;
    await controller.check();
    controller.start("1.0.1", "now");
    await settle();
    expect(calls).toEqual(ORDER);
  });

  it("releases the queue and stays released when cancelled while waiting", async () => {
    const { controller, calls, daemonState } = createUpdate();
    daemonState.readiness = BUSY;
    await controller.check();
    controller.start("1.0.1", "when-idle");
    await vi.advanceTimersByTimeAsync(HOLD_RENEWAL_MS);
    await controller.cancel();
    expect(controller.getStatus()).toMatchObject({ phase: "idle", error: null });
    daemonState.readiness = IDLE;
    await vi.advanceTimersByTimeAsync(HOLD_RENEWAL_MS * 5);
    expect(daemonState.isHeld).toBe(false);
    expect(calls).toEqual(["download"]);
  });

  it("releases the queue when cancelled while downloading", async () => {
    const { controller, calls, daemonState } = createUpdate({ download: waitForCancel });
    await controller.check();
    controller.start("1.0.1", "when-idle");
    await settle();
    expect(daemonState.isHeld).toBe(true);
    await controller.cancel();
    expect(controller.getStatus()).toMatchObject({ phase: "idle", error: null });
    expect(daemonState.isHeld).toBe(false);
    expect(calls).toEqual([]);
  });

  it("leaves the daemon alone when the download fails", async () => {
    const { controller, calls, daemonState } = createUpdate({
      download: async () => {
        throw new UpdateError("the wrong size");
      },
    });
    await controller.check();
    controller.start("1.0.1", "when-idle");
    await settle();
    expect(calls).toEqual([]);
    expect(daemonState.isHeld).toBe(false);
    expect(controller.getStatus()).toMatchObject({ phase: "idle", error: "the wrong size" });
  });

  it("starts nothing and goes back to the daemon when it does not stop", async () => {
    const { controller, calls, daemonState } = createUpdate();
    daemonState.stops = false;
    await controller.check();
    controller.start("1.0.1", "when-idle");
    await settle();
    expect(calls).toEqual(["download", "stop 42", "start daemon"]);
    expect(daemonState.isHeld).toBe(false);
    expect(controller.getStatus().error).toContain("the daemon did not stop");
  });

  it.each([
    ["the backup fails", { backUpState: async () => Promise.reject(new UpdateError("no backup")) }, "no backup"],
    ["the installer changed", { verify: async () => Promise.reject(new UpdateError("changed")) }, "changed"],
    ["the installer cannot start", { startInstaller: async () => Promise.reject(new UpdateError("not started")) }, "not started"],
  ])("starts the daemon again and keeps the app open when %s", async (_name, overrides, reason) => {
    const { controller, calls, marker } = createUpdate(overrides);
    await controller.check();
    controller.start("1.0.1", "now");
    await settle();
    expect(calls.at(-1)).toBe("start daemon");
    expect(calls).not.toContain("start installer");
    expect(calls).not.toContain("quit");
    expect(marker.value).toBeNull();
    expect(controller.getStatus()).toMatchObject({ phase: "idle", error: reason });
  });

  it("asks to restart a daemon that is too old", async () => {
    const { controller, calls, daemonState } = createUpdate();
    await controller.check();
    vi.spyOn(controller["deps"].daemon, "getReadiness").mockRejectedValue(new Error("Unknown method getUpdateReadiness"));
    controller.start("1.0.1", "when-idle");
    await settle();
    expect(calls).toEqual([]);
    expect(daemonState.isHeld).toBe(false);
    expect(controller.getStatus().error).toContain("Restart the daemon in the Agents tab");
  });

  it("counts a daemon that is not running as stopped", async () => {
    const { controller, calls, daemonState } = createUpdate();
    daemonState.readiness = null;
    await controller.check();
    controller.start("1.0.1", "when-idle");
    await settle();
    expect(calls).toEqual(ORDER.filter((call) => !call.startsWith("stop")));
  });

  it("refuses another version, a second update and an app that runs from source", async () => {
    const { controller } = createUpdate({ download: waitForCancel });
    await controller.check();
    expect(() => controller.start("9.9.9", "now")).toThrow("no longer the newest");
    controller.start("1.0.1", "now");
    expect(() => controller.start("1.0.1", "now")).toThrow("already in progress");
    const fromSource = createUpdate({ canInstall: false }).controller;
    await fromSource.check();
    expect(() => fromSource.start("1.0.1", "now")).toThrow("git pull");
  });
});

describe("checking for updates", () => {
  it("checks at once and then every 4 hours, and hides failures", async () => {
    const findNewestRelease = vi.fn().mockRejectedValue(new UpdateError("offline"));
    const { controller } = createUpdate({ findNewestRelease });
    controller.startChecking();
    await vi.advanceTimersByTimeAsync(UPDATE_CHECK_INTERVAL_MS - 1);
    expect(findNewestRelease).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(findNewestRelease).toHaveBeenCalledTimes(2);
    expect(controller.getStatus()).toMatchObject({ latest: null, error: null });
    await expect(controller.check()).rejects.toThrow("offline");
  });

  it("does not check while an update is in progress", async () => {
    const findNewestRelease = vi.fn().mockResolvedValue(RELEASE);
    const { controller } = createUpdate({ findNewestRelease, download: waitForCancel });
    await controller.check();
    controller.start("1.0.1", "now");
    await controller.check();
    expect(findNewestRelease).toHaveBeenCalledTimes(1);
  });
});

describe("opening the app after an update", () => {
  it("says once which version it is on and removes the installer", async () => {
    const { controller, calls, marker } = createUpdate({ currentVersion: "1.0.1" });
    marker.value = { from: "1.0.0", to: "1.0.1" };
    await controller.reportPreviousUpdate();
    expect(controller.getStatus().notice).toEqual({ isError: false, message: "Updated to 1.0.1" });
    expect(calls).toEqual(["remove downloads"]);
    controller.dismissNotice();
    await controller.reportPreviousUpdate();
    expect(controller.getStatus().notice).toBeNull();
  });

  it("says that the update did not finish and keeps the installer", async () => {
    const { controller, calls, marker } = createUpdate();
    marker.value = { from: "1.0.0", to: "1.0.1" };
    await controller.reportPreviousUpdate();
    expect(controller.getStatus().notice).toMatchObject({ isError: true, message: expect.stringContaining("C:/updates/1.0.1.exe") });
    expect(marker.value).toBeNull();
    expect(calls).toEqual([]);
  });
});
