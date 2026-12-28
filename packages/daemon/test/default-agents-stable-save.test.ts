import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProfile } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StateStore } from "../src/state-store.ts";
import { createDefaultTeam } from "../src/team.ts";
import { createFleetIn } from "./fixtures/fleet.ts";

const STATE_WITHOUT_A_TEAM = { projects: [{ id: "p1", name: "demo", repoPath: "C:/repos/demo" }], runs: [] };
const DEFAULT_AGENTS: AgentProfile[] = [
  { id: "supervisor", name: "Supervisor", role: "supervise", model: null, skills: ["af-write-requirement"], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "planner", name: "Planner", role: "plan", model: null, skills: ["af-planning", "af-review-adversarial-general"], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "developer", name: "Developer", role: "dev", model: null, skills: ["af-start-coding", "af-debugging"], instructions: "", projectIds: [], commandAllowlist: ["*"] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: ["af-review-diff"], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "deep-reviewer", name: "Deep reviewer", role: "review", model: null, skills: ["af-review-diff", "af-review-edge-case-hunter", "af-review-verification-gap"], instructions: "", projectIds: [], commandAllowlist: [] },
];

let work: string;

beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-default-agents-"));
});

afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

async function startAndReadState(statePath: string): Promise<Buffer> {
  await createFleetIn(join(work, "tasks"), { store: new StateStore(statePath) });
  return readFileSync(statePath);
}

describe("the default agents", () => {
  it("are saved so that a restart keeps the state file byte for byte", async () => {
    const statePath = join(work, "state.json");
    writeFileSync(statePath, JSON.stringify(STATE_WITHOUT_A_TEAM));

    const first = await startAndReadState(statePath);
    const second = await startAndReadState(statePath);

    expect(JSON.parse(first.toString("utf8"))).toMatchObject({ agents: DEFAULT_AGENTS });
    expect(second.toString("utf8")).toBe(first.toString("utf8"));
    expect(second.equals(first)).toBe(true);
  });

  it("keep every value", () => {
    expect(createDefaultTeam().agents).toEqual(DEFAULT_AGENTS);
  });
});
