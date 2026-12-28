import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_ANTI_STUCK, type RepositorySettings, type WorkerSettings } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FixTaskContext } from "../src/fix-task-writer.ts";
import type { OpenPullRequest, PullRequestSource } from "../src/pr-reviewer.ts";
import { createFleetIn, createStateWithTasks, WAIT, type FleetOverrides } from "./fixtures/fleet.ts";

const DEVELOPER_COMMANDS = ["pnpm test", "node"];
const LANDS_LOCALLY = "lands locally";
const NO_DEVELOPER = "no developer";
const DESCRIPTION = "Do it.\n\nDone when:\n- It works — Proof: `node check.mjs` prints PASS";
const LOCAL_LANDING: RepositorySettings = { projectId: "p1", linkPaths: [], setupCommands: [], gates: [], reviewRounds: 20, landing: "local", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash", testAccounts: [], antiStuck: { ...DEFAULT_ANTI_STUCK, probeAcceptance: false } };
const PULL_REQUEST: OpenPullRequest = { number: 1, title: "Change 1", url: "https://fake.invalid/pr/1", body: "", headRef: "feat/1", headSha: "sha-1", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "failing", failingChecks: ["test"], files: ["src/a.ts"] };
const PR_WORKER: WorkerSettings = { id: "pr-reviewer", isEnabled: true, mode: "merge", projectIds: ["p1"], intervalMinutes: 60, agentId: null, maxParallelReviews: 1 };
const SOURCE: PullRequestSource = {
  listMine: async () => [PULL_REQUEST],
  failureLog: async () => "test failed",
  squashMerge: async () => undefined,
  upsertStatusComment: async () => undefined,
  readBody: async () => ({ body: "", isOpen: true }),
  writeBody: async (_repoPath, _url, body) => body,
  writeDiff: async () => undefined,
  fetchHead: async () => undefined,
};

let work: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), "agent-fleet-default-developer-"));
});
afterEach(() => rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));

async function fleetWith(repositorySettings: RepositorySettings[], overrides: FleetOverrides = {}) {
  const base = await createStateWithTasks(join(work, "tasks"), [{}]);
  const agents = base.agents.map((agent) => (agent.role === "dev" ? { ...agent, projectIds: [], commandAllowlist: DEVELOPER_COMMANDS } : agent));
  const state = { ...base, agents, repositorySettings, tasks: [], runs: [] };
  return createFleetIn(join(work, "tasks"), { store: { load: async () => state, save: async () => undefined }, rescueTask: async () => Promise.reject(new Error("No rescue is expected")), ...overrides });
}

async function gapsOfCheckedTask(repositorySettings: RepositorySettings[]): Promise<string> {
  const { orchestrator } = await fleetWith(repositorySettings);
  const { gaps } = await orchestrator.checkTask({ homeProjectId: "p1", title: "Task", description: DESCRIPTION, goal: null, mode: { kind: "workflow", workflowId: "two" }, priority: "P2", risk: "low", dependsOn: [], targetBranch: null, parentId: null, integrationBranch: null, proofs: ["node check.mjs"] });
  return gaps.join("\n");
}

describe("a Developer bound to no repository", () => {
  it("lets a task be checked in a repository nobody has configured", async () => {
    const gaps = await gapsOfCheckedTask([]);

    expect(gaps).not.toContain(LANDS_LOCALLY);
    expect(gaps).not.toContain(NO_DEVELOPER);
  });

  it("does not make up for a repository that chose to land locally", async () => {
    const gaps = await gapsOfCheckedTask([LOCAL_LANDING]);

    expect(gaps).toContain(LANDS_LOCALLY);
    expect(gaps).not.toContain(NO_DEVELOPER);
  });

  it("gets the fix task of a pull request at the first writing, for its own commands", async () => {
    const asked: FixTaskContext[] = [];
    const { orchestrator } = await fleetWith([], {
      pullRequests: { source: SOURCE, intervalMinutes: 0, dataDir: work },
      writeFixTask: async (context) => {
        asked.push(context);
        return { canFix: true, blocker: null, title: "Fix the test", description: DESCRIPTION, goal: null };
      },
    });

    await orchestrator.saveWorkerSettings(PR_WORKER);
    await orchestrator.reviewPullRequestsNow(undefined);
    await vi.waitFor(() => expect(orchestrator.listTasks().map((task) => task.fixesPullRequest?.url)).toEqual([PULL_REQUEST.url]), WAIT);

    expect(asked.map((context) => context.developerCommands)).toEqual([DEVELOPER_COMMANDS]);
    expect(asked[0]?.previous).toBeUndefined();
  });
});
