import { describe, expect, it } from "vitest";
import type { UpdateStatus } from "../../ipc-contract";
import { describeRestartCost, describeRunningWork, updateButtonLabel } from "./update-text";

const STATUS: UpdateStatus = { currentVersion: "1.0.0", canInstall: true, latest: { version: "1.0.1", notes: "" }, phase: "idle", progressPercent: 40, waitingFor: null, error: null, notice: null };

describe("updateButtonLabel", () => {
  it.each([
    ["nothing newer", { latest: null }, null],
    ["a newer version", {}, "Update 1.0.1"],
    ["a download", { phase: "downloading" }, "Downloading 40%"],
    ["waiting for tasks", { phase: "waiting", waitingFor: { runningTasks: 2, otherRuns: 1 } }, "Waiting for 2 tasks"],
    ["waiting for other agents", { phase: "waiting", waitingFor: { runningTasks: 0, otherRuns: 1 } }, "Waiting for 1 agent"],
    ["waiting for a step to be saved", { phase: "waiting", waitingFor: { runningTasks: 0, otherRuns: 0 } }, "Waiting for agents"],
    ["the installation", { phase: "installing" }, "Installing…"],
  ] satisfies Array<[string, Partial<UpdateStatus>, string | null]>)("shows %s", (_name, changes, label) => {
    expect(updateButtonLabel({ ...STATUS, ...changes })).toBe(label);
  });
});

describe("the running work", () => {
  it.each([
    [{ runningTasks: 1, otherRuns: 0 }, "1 task is running."],
    [{ runningTasks: 2, otherRuns: 0 }, "2 tasks are running."],
    [{ runningTasks: 1, otherRuns: 1 }, "1 task and 1 quick run or review are running."],
    [{ runningTasks: 0, otherRuns: 2 }, "2 quick runs or reviews are running."],
  ])("names %j", (work, text) => {
    expect(describeRunningWork(work)).toBe(text);
  });

  it("says that the current step starts again", () => {
    expect(describeRestartCost({ runningTasks: 2, otherRuns: 0 })).toBe("If you update now, the step each one is on starts again from the beginning.");
  });
});
