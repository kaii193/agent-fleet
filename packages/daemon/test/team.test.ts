import type { AgentProfile } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { slugify } from "../src/team-file.ts";
import { createDefaultTeam, TeamRegistry } from "../src/team.ts";

const developer = (id: string, projectIds: string[]): AgentProfile => ({ id, name: id, role: "dev", model: null, skills: [], instructions: "", projectIds, commandAllowlist: [] });
const registryOf = (agents: AgentProfile[]) => new TeamRegistry({ agents, workflows: [] }, { listSkills: async () => [] }, () => "new-id");

describe("createDefaultTeam", () => {
  it("names every agent and workflow so that its id survives being stored in a file", () => {
    const { agents, workflows } = createDefaultTeam();
    expect([...agents, ...workflows].filter((entry) => slugify(entry.name) !== entry.id)).toEqual([]);
  });

  it("uses only its own agents, in their role, and waits for nobody", () => {
    const { agents, workflows } = createDefaultTeam();
    const steps = workflows.flatMap((workflow) => workflow.steps);
    expect(steps.every((step) => agents.find((agent) => agent.id === step.agentId)?.role === step.role)).toBe(true);
    expect(steps.some((step) => step.waitForApproval)).toBe(false);
  });
});

describe("TeamRegistry.developerFor", () => {
  it("prefers the developer bound to the repository", () => {
    expect(registryOf([developer("anyone", []), developer("bound", ["p1"])]).developerFor("p1")?.id).toBe("bound");
  });

  it("falls back to a developer bound to no repository", () => {
    expect(registryOf([developer("other", ["p2"]), developer("anyone", [])]).developerFor("p1")?.id).toBe("anyone");
  });

  it("does not lend a developer bound to another repository", () => {
    expect(registryOf([developer("other", ["p2"])]).developerFor("p1")).toBeUndefined();
  });
});
