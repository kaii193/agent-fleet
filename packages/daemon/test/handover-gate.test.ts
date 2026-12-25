import type { Task } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { handoverGaps, isCommandAllowed } from "../src/handover-gate.ts";

const task = (fields: Partial<Task>): Task => ({ criteria: [], description: "Do it.\n\nDone when:\n- c1 — Proof: a script prints it", goal: null, acceptance: [], parentId: null, integrationBranch: null, fixesPullRequest: null, ...fields }) as Task;
const ready = { landsByPullRequest: true, rescuerActs: true, developerCommands: ["*"] };

describe("isCommandAllowed", () => {
  it("matches whole words, path prefixes and every part of a compound command", () => {
    expect(isCommandAllowed("pnpm test --run", ["pnpm test"])).toBe(true);
    expect(isCommandAllowed("pnpm testing", ["pnpm test"])).toBe(false);
    expect(isCommandAllowed("python scripts/eval.py", ["python scripts/"])).toBe(true);
    expect(isCommandAllowed("pnpm build && node check.mjs", ["pnpm build"])).toBe(false);
    expect(isCommandAllowed("CI=1 pnpm test", ["pnpm test"])).toBe(true);
    expect(isCommandAllowed("anything at all", ["*"])).toBe(true);
  });
});

describe("handoverGaps", () => {
  it("lets a task through that can run to its pull request with no person", () => {
    expect(handoverGaps(task({}), ready)).toEqual([]);
    expect(handoverGaps(task({ description: "No list here", goal: { condition: "x works", rounds: 8 } } as Partial<Task>), ready)).toEqual([]);
  });

  it("names each gap: no criteria, local landing, no rescuer, a refused acceptance command, no developer", () => {
    expect(handoverGaps(task({ description: "Just do it" }), ready)[0]).toContain("Done when");
    expect(handoverGaps(task({}), { ...ready, landsByPullRequest: false })[0]).toContain("lands locally");
    expect(handoverGaps(task({}), { ...ready, rescuerActs: false })[0]).toContain("Task Rescue Worker");
    expect(handoverGaps(task({ acceptance: ["pnpm eval"] }), { ...ready, developerCommands: ["pnpm test"] })[0]).toContain("`pnpm eval`");
    expect(handoverGaps(task({}), { ...ready, developerCommands: null })[0]).toContain("no developer");
  });

  it("lets a repository nobody has configured land locally, and only that one", () => {
    expect(handoverGaps(task({}), { ...ready, landsByPullRequest: false, acceptsLocalLanding: true })).toEqual([]);
    expect(handoverGaps(task({}), { ...ready, landsByPullRequest: false, acceptsLocalLanding: false })[0]).toContain("lands locally");
  });

  it("does not ask a sub-task or a pull request fix to land by pull request of its own", () => {
    expect(handoverGaps(task({ parentId: "p" }), { ...ready, landsByPullRequest: false })).toEqual([]);
    expect(handoverGaps(task({ fixesPullRequest: { url: "u" } } as Partial<Task>), { ...ready, landsByPullRequest: false })).toEqual([]);
  });
});
