import { openSetupTodos, type LandingPullRequest } from "@agent-fleet/shared";
import { vi } from "vitest";
import { openBoxesOf, tickBoxes } from "../../src/person-todo-body.ts";
import type { OpenPullRequest, PullRequestSource } from "../../src/pr-reviewer.ts";
import type { PullRequestFacts } from "../../src/task-landing.ts";
import { createFleetIn, createStateWithTasks, settle, WAIT } from "./fleet.ts";

export const SETUP_URL = "https://example.invalid/shop/pull/3";
export const SETUP_ITEMS = ["[before-merge] **Thêm khoá MAP_API_KEY** vào .env", "[before-merge] Mở cổng 8443"];
const WORKER_INTERVAL_MINUTES = 60;
const LONGER_THAN_FACTS_LAST_MS = 10 * 60_000;

const factsOf = (body: string): PullRequestFacts => ({ setupTodos: openSetupTodos(openBoxesOf(body), []), isDraft: false, mergeable: "MERGEABLE", checks: "passing", failingChecks: [] });

const listedWith = (body: string): OpenPullRequest => ({ number: 3, title: "Setup", url: SETUP_URL, body, headRef: "feat/setup", headSha: "abc", baseRef: "main", isDraft: false, labels: [], mergeable: "MERGEABLE", checks: "pending", failingChecks: [], files: [] });

export async function createSetupLanding(root: string, { note, autoMerge = false, isWorkerOn = false }: { note: string | null; autoMerge?: boolean; isWorkerOn?: boolean }) {
  let body = ["## Cần người làm trước khi merge", "", ...SETUP_ITEMS.map((item) => `- [ ] ${item}`), ""].join("\n");
  let clock = Date.parse("2026-12-24T00:00:00.000Z");
  let readingAllowed = Promise.resolve();
  const pullRequestFacts = vi.fn(async () => {
    const facts = factsOf(body);
    await readingAllowed;
    return facts;
  });
  const pullRequest: LandingPullRequest = { ...factsOf(body), checkedAt: new Date(clock).toISOString() };
  const state = await createStateWithTasks(root, [{ id: "setup", stage: "done", landings: [{ projectId: "p1", branch: "feat/setup", prUrl: SETUP_URL, autoMerge, state: "open", note, pullRequest }] }]);
  const listMine = vi.fn(async () => {
    if (!isWorkerOn) return [];
    const listed = [listedWith(body)];
    await readingAllowed;
    return listed;
  });
  const source: PullRequestSource = {
    listMine,
    failureLog: async () => "",
    squashMerge: async () => undefined,
    upsertStatusComment: async () => undefined,
    readBody: async () => ({ body, isOpen: true }),
    writeBody: async (_repoPath, _url, written) => (body = written),
    writeDiff: async () => undefined,
    fetchHead: async () => undefined,
  };
  const { orchestrator } = await createFleetIn(root, {
    store: { load: async () => state, save: async () => undefined },
    pullRequests: { source, intervalMinutes: isWorkerOn ? WORKER_INTERVAL_MINUTES : 0, dataDir: root },
    landingGit: { pullRequestFacts },
    now: () => new Date(clock),
  });
  return {
    orchestrator,
    pullRequestFacts,
    listMine,
    landing: () => {
      const landing = orchestrator.listTasks().find((task) => task.id === "setup")?.landings[0];
      if (!landing) throw new Error("The landing is gone");
      return landing;
    },
    tickOnGitHub: (items: string[]) => {
      body = tickBoxes(body, items).body;
    },
    untickOnGitHub: (item: string) => {
      body = body.replace(`- [x] ${item}`, `- [ ] ${item}`);
    },
    holdReading: () => {
      let release: () => void = () => undefined;
      readingAllowed = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
    runSchedulerTick: async () => {
      clock += LONGER_THAN_FACTS_LAST_MS;
      orchestrator.pumpTasks();
      await vi.waitFor(() => {
        if (!orchestrator.getUpdateReadiness().isIdle) throw new Error("The scheduler tick is still running");
      }, WAIT);
      await settle();
    },
  };
}
