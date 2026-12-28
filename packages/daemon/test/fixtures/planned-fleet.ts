import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acceptanceProofOf, criterionProofsOf, type RunEvent } from "@agent-fleet/shared";
import { expect, vi } from "vitest";
import { createTask, WAIT } from "./fleet.ts";
import { createStateWithRepository, openFleet, tasksRootOf } from "./reopenable-fleet.ts";

export { WAIT };
export const TEST_TIMEOUT_MS = 60_000;
export const SUITE_FAILURE = "FAIL cart.test.ts > adds VAT: expected 110 but got 100";
export const PRICE = "The cart shows the price with VAT";
export const SUITE = "Nothing else breaks";
export const PRICE_CRITERION = `${PRICE} — Bằng chứng: Script \`node price.mjs\` prints 110`;

// A gate that passes until the file suiteFails exists.
export function createSuiteGate(work: string): { gate: string; suiteFails: string } {
  const suiteFails = join(work, "suite.fails");
  const script = join(work, "suite.mjs");
  writeFileSync(script, `import { existsSync } from "node:fs";\nif (existsSync(${JSON.stringify(suiteFails)})) {\n  console.log(${JSON.stringify(SUITE_FAILURE)});\n  process.exit(1);\n}\nconsole.log("Tests 12 passed");\n`);
  return { gate: `node "${script.replaceAll("\\", "/")}"`, suiteFails };
}

export const report = (sections: string) => `## Tiêu chí hoàn thành\n\n${sections}\n\nSummary: Mọi tiêu chí chạy đúng.\nVerdict: clear\n`;
export const PRICE_SECTION = `### 1. ${PRICE_CRITERION}\n\n**Kết quả:** Đạt\n\n**Bằng chứng:** 110\n\n<sub>Lệnh: \`node -e "process.exit(0)"\`</sub>`;

interface PlannedTaskOptions {
  hasReview?: boolean;
  suiteOutcome?: string;
  suiteProof?: string;
  extraGates?: string[];
  // Adds a second repository, "other", with these gates, which the plan also changes, after the first.
  otherGates?: string[] | null;
}

// A task whose planner has just written a plan with two criteria: the price, which the developer
// proves with a script, and the suite's, whose outcome and proof the caller chooses.
export async function openPlannedTask(work: string, gate: string, { hasReview = true, suiteOutcome = SUITE, suiteProof = `Script chạy \`${gate}\` và pass`, extraGates = [], otherGates = null }: PlannedTaskOptions = {}) {
  const suiteCriterion = `${suiteOutcome} — Bằng chứng: ${suiteProof}`;
  const base = await createStateWithRepository(work, [...extraGates, gate]);
  const [dev] = base.agents;
  if (!dev) throw new Error("The state has no developer");
  const steps = [{ role: "plan" as const, agentId: "planner", waitForApproval: false }, ...(base.workflows[0]?.steps ?? []).filter((step) => hasReview || step.role !== "review")];
  const state = { ...base, agents: [...base.agents, { ...dev, id: "planner", name: "Planner", role: "plan" as const }], workflows: base.workflows.map((workflow) => ({ ...workflow, steps })) };
  if (otherGates) {
    const [project] = base.projects;
    const [settings] = base.repositorySettings;
    if (!project || !settings) throw new Error("The state has no repository");
    state.projects = [project, { ...project, id: "p2", name: "other" }];
    state.repositorySettings = [settings, { ...settings, projectId: "p2", gates: otherGates }];
    state.workspaces = [{ id: "w1", name: "Both", rootPath: work, repos: [project.id, "p2"].map((projectId) => ({ projectId, role: "app", hint: "" })), sharedSkills: [], contextPath: null, claudeMdExcludes: [] }];
  }
  const events = new Map<string, RunEvent[]>();
  const instructions = new Map<string, string>();
  const fleet = await openFleet(work, state, {
    runLog: { append: (runId, event) => void events.set(runId, [...(events.get(runId) ?? []), event]), close: async () => undefined, read: async (runId) => events.get(runId) ?? [] },
    contextFiles: {
      isDirectory: async () => true,
      readWorkspaceContext: async () => null,
      writeWorkspaceContext: async () => undefined,
      assertWorkspaceContextReady: async () => undefined,
      prepareRunContext: async (runId, _workspace, _project, text) => {
        instructions.set(runId, text ?? "");
        return null;
      },
    },
  });
  await createTask(fleet.orchestrator);
  const directory = join(tasksRootOf(work), fleet.task().id);
  const agent = async (index: number) => {
    await vi.waitFor(() => expect(fleet.started.length).toBeGreaterThan(index), WAIT);
    const started = fleet.started[index];
    if (!started) throw new Error(`Agent ${index} did not start`);
    return started;
  };
  const planner = await agent(0);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "plan.md"), `# Plan\n\n## Tiêu chí\n\n- ${PRICE_CRITERION}\n- ${suiteCriterion}\n\n## Decisions\n\n- None\n\n## Cần người làm\n\n- None\n`);
  writeFileSync(join(directory, "order.json"), JSON.stringify({ order: otherGates ? [["demo"], ["other"]] : [["demo"]] }));
  planner.succeed();
  return {
    ...fleet,
    directory,
    suiteCriterion,
    agent,
    instructionsOf: (index: number) => instructions.get(fleet.run("dev", index).id) ?? "",
    async endDeveloper(index: number, finalText: string) {
      const developer = await agent(index);
      developer.input.onEvent({ kind: "assistant-text", text: "Goal set: the goal" });
      developer.succeed(finalText);
    },
    async endQc(index: number, text: string) {
      const qc = await agent(index);
      writeFileSync(join(directory, "review.md"), text);
      qc.succeed();
    },
  };
}

export type PlannedFleet = Awaited<ReturnType<typeof openPlannedTask>>;

export const resultsIn = (directory: string) => criterionProofsOf(acceptanceProofOf(readFileSync(join(directory, "review.md"), "utf8")) ?? "").map(({ criterion, result }) => [criterion, result]);
