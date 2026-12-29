import { expect, it } from "vitest";
import { groupKeyOf } from "./board-groups";
import { makeTask, SAMPLE_NOW } from "./sample-task";

// What a task looks like after its draft pull request was refused: the landing needs the stopKind to
// open a draft, so it stays, and nothing is written for a person.
const refusedDraft = makeTask({
  stage: "failed",
  stopKind: "stalled",
  needsPerson: null,
  isRetryable: false,
  failureKind: "spec",
  failureReason: "GitHub refused the draft pull request: the title does not follow the rules.",
  steps: [{ role: "dev", agentId: "dev", waitForApproval: false }],
});

it.each([
  { rescuer: "off", rescuerActs: false, group: "decide" },
  { rescuer: "acting", rescuerActs: true, group: "retrying" },
])("puts a refused draft in $group with the Task Rescue Worker $rescuer", ({ rescuer, rescuerActs, group }) => {
  const shown = groupKeyOf(refusedDraft, { tasksById: new Map([[refusedDraft.id, refusedDraft]]), now: SAMPLE_NOW, rescuerActs });
  console.log(`stopKind=${refusedDraft.stopKind}, needsPerson=${refusedDraft.needsPerson}, rescue worker ${rescuer}: ${shown}`);

  expect(shown).toBe(group);
});
