import type { RunEvent, Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { appReducer, INITIAL_APP_STATE, type AppAction } from "./app-state";
import { appendUnseen, LiveUpdates } from "./live-updates";

function makeTask(stage: Task["stage"]): Task {
  return { id: "t1", title: "Third", stage } as Task;
}

const textEvent = (text: string): RunEvent => ({ kind: "assistant-text", text });

describe("LiveUpdates", () => {
  it("keeps the newer task when an update overtakes the task list", async () => {
    const liveUpdates = new LiveUpdates<AppAction>();
    let sendList: (tasks: Task[]) => void = () => undefined;
    const waiting = liveUpdates.waitFor(() => new Promise<Task[]>((resolve) => (sendList = resolve)));

    const update: AppAction = { type: "task-updated", task: makeTask("developing") };
    liveUpdates.record(update);
    sendList([makeTask("backlog")]);
    const { answer, updatesSinceRequest } = await waiting;
    const actions: AppAction[] = [update, { type: "tasks-loaded", tasks: answer }, ...updatesSinceRequest];

    expect(actions.reduce(appReducer, INITIAL_APP_STATE).tasks).toEqual([makeTask("developing")]);
  });

  it("does not return updates from before the request or after the answer", async () => {
    const liveUpdates = new LiveUpdates<string>();
    liveUpdates.record("before");

    const { updatesSinceRequest } = await liveUpdates.waitFor(async () => liveUpdates.record("during"));
    liveUpdates.record("after");

    expect(updatesSinceRequest).toEqual(["during"]);
  });

  it("gives every open request its own updates", async () => {
    const liveUpdates = new LiveUpdates<string>();
    let answerFirst: () => void = () => undefined;
    const first = liveUpdates.waitFor(() => new Promise<void>((resolve) => (answerFirst = resolve)));
    liveUpdates.record("one");

    const second = await liveUpdates.waitFor(async () => liveUpdates.record("two"));
    answerFirst();

    expect((await first).updatesSinceRequest).toEqual(["one", "two"]);
    expect(second.updatesSinceRequest).toEqual(["two"]);
  });

  it("passes on the error of a failed request", async () => {
    const request = new LiveUpdates<string>().waitFor(() => Promise.reject(new Error("daemon gone")));

    await expect(request).rejects.toThrow("daemon gone");
  });
});

describe("appendUnseen", () => {
  it("adds the live events that the loaded log does not have yet", () => {
    expect(appendUnseen([textEvent("a"), textEvent("b")], [textEvent("b"), textEvent("c")])).toEqual([textEvent("a"), textEvent("b"), textEvent("c")]);
  });

  it("adds nothing when the log already has every live event", () => {
    expect(appendUnseen([textEvent("a"), textEvent("b")], [textEvent("a"), textEvent("b")])).toEqual([textEvent("a"), textEvent("b")]);
  });

  it("adds every live event when the log has none of them", () => {
    expect(appendUnseen([textEvent("a")], [textEvent("b"), textEvent("c")])).toEqual([textEvent("a"), textEvent("b"), textEvent("c")]);
    expect(appendUnseen([], [textEvent("a")])).toEqual([textEvent("a")]);
  });
});
