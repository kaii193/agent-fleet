import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { suspectTodoOf, type RunEvent } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openBoxesOf } from "../src/person-todo-body.ts";
import { CHECKS_LEFT_OUT, CHECKS_SUMMARY, commandsLeftOutLine, DEVELOPER_LEFT_OUT, DEVELOPER_SUMMARY, fitPullRequestBody, PULL_REQUEST_BODY_LIMIT, type PullRequestBodyParts } from "../src/pull-request-body.ts";
import { LandingError } from "../src/task-landing.ts";
import { createRepository } from "./fixtures/done-elsewhere.ts";
import { createFleetIn, createStateWithTasks, createTask } from "./fixtures/fleet.ts";

const GITHUB_LIMIT = 65_536;
const LANDING_TIMEOUT_MS = 10_000;
const COMMAND_COUNT = 85;
const COMMAND_LENGTH = 600;
const BOXES = ["[before-merge] Thêm khoá MAP_API_KEY", "[before-merge] Mở cổng 8443"];
const ENDING = "---\nOpened by Agent Fleet after QC tested every criterion and passed it.\n";
const BOX_SECTION = `## Cần người làm trước khi merge\n\n${BOXES.map((box) => `- [ ] ${box}`).join("\n")}\n\n`;

const requiredOf = (length: number) => `Closes #12\n\n${"c".repeat(length - 12 - 2 - BOX_SECTION.length)}\n\n${BOX_SECTION}`;
const commandLine = (index: number) => `  - \`node check-${index}.mjs\` → `.padEnd(COMMAND_LENGTH, "x");
const developerOf = (count: number) => ["# Proof: Task", "", "- Checks run in the last round:", ...Array.from({ length: count }, (_, index) => commandLine(index + 1)), "", "## Review", "", "Verdict: clear"].join("\n");
const partsOf = (changes: Partial<PullRequestBodyParts>): PullRequestBodyParts => ({ required: requiredOf(2_000), checks: "pnpm test: 614 passed", developer: developerOf(3), ending: ENDING, ...changes });
const countOf = (text: string, part: string) => text.split(part).length - 1;

function report(name: string, body: string): void {
  console.log(`${name}: ${body.length} characters (limit ${PULL_REQUEST_BODY_LIMIT}), ${countOf(body, "  - `node check-")} command line(s) kept, open boxes: ${JSON.stringify(openBoxesOf(body))}`);
}

function expectWellFormed(body: string): void {
  expect(body.length).toBeLessThanOrEqual(PULL_REQUEST_BODY_LIMIT);
  expect(openBoxesOf(body)).toEqual(BOXES);
  expect(body.endsWith(ENDING)).toBe(true);
  expect(countOf(body, "<details>")).toBe(countOf(body, "</details>"));
}

describe("fitPullRequestBody", () => {
  it("leaves a short description unchanged", () => {
    const parts = partsOf({});
    const body = fitPullRequestBody(parts);
    report("short", body);
    expect(body).toBe(`${parts.required}<details><summary>${CHECKS_SUMMARY}</summary>\n\n${parts.checks}\n\n</details>\n\n<details><summary>${DEVELOPER_SUMMARY}</summary>\n\n${parts.developer}\n\n</details>\n\n${ENDING}`);
  });

  it("keeps the newest whole command lines and every required part when 85 commands are too long", () => {
    const parts = partsOf({ required: requiredOf(37_600), developer: developerOf(COMMAND_COUNT) });
    const body = fitPullRequestBody(parts);
    report("85 commands", body);
    const kept = Array.from({ length: COMMAND_COUNT }, (_, index) => index + 1).filter((index) => body.includes(commandLine(index)));
    expectWellFormed(body);
    expect(body.startsWith(parts.required)).toBe(true);
    expect(body).toContain(parts.checks);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.at(-1)).toBe(COMMAND_COUNT);
    expect(kept[0]).toBe(COMMAND_COUNT - kept.length + 1);
    expect(countOf(body, "  - `node check-")).toBe(kept.length);
    expect(body).toContain(commandsLeftOutLine(COMMAND_COUNT - kept.length));
    expect(body.length + COMMAND_LENGTH + 1).toBeGreaterThan(PULL_REQUEST_BODY_LIMIT);
  });

  it("replaces the checks only when leaving out commands is not enough", () => {
    const longChecks = `\`\`\`\n${"t".repeat(30_000)}\n\`\`\``;
    const kept = fitPullRequestBody(partsOf({ required: requiredOf(20_000), checks: longChecks, developer: developerOf(COMMAND_COUNT) }));
    report("30,000 characters of checks, room for them", kept);
    expectWellFormed(kept);
    expect(kept).toContain(longChecks);

    const replaced = fitPullRequestBody(partsOf({ required: requiredOf(37_600), checks: longChecks, developer: developerOf(COMMAND_COUNT) }));
    report("30,000 characters of checks, no room", replaced);
    expectWellFormed(replaced);
    expect(replaced).not.toContain("ttt");
    expect(replaced).not.toContain("```");
    expect(replaced).toContain(CHECKS_LEFT_OUT);
    expect(replaced).toContain(commandLine(COMMAND_COUNT));
  });

  it("replaces a developer block that is too long without its command lines", () => {
    const body = fitPullRequestBody(partsOf({ required: requiredOf(37_600), developer: "g".repeat(30_000) }));
    report("long developer text", body);
    expectWellFormed(body);
    expect(body).toContain(DEVELOPER_LEFT_OUT);
  });

  it("leaves both blocks out when even their notes do not fit", () => {
    const required = requiredOf(PULL_REQUEST_BODY_LIMIT - ENDING.length);
    const body = fitPullRequestBody(partsOf({ required }));
    report("required text exactly at the limit", body);
    expectWellFormed(body);
    expect(body).toBe(`${required}${ENDING}`);
  });

  it("refuses required text over the limit and says how long it is", () => {
    const required = requiredOf(PULL_REQUEST_BODY_LIMIT);
    const attempt = () => fitPullRequestBody(partsOf({ required }));
    expect(attempt).toThrow(LandingError);
    expect(attempt).toThrow(String(PULL_REQUEST_BODY_LIMIT + ENDING.length));
  });
});

describe("landing a task whose developer ran 85 long commands", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "agent-fleet-pr-body-test-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  it("gives GitHub a description it accepts, with every to-do box, and keeps proof.md complete", async () => {
    const shop = createRepository(root, "shop");
    const base = await createStateWithTasks(root, [{}]);
    const state = {
      ...base,
      tasks: [],
      projects: base.projects.map((project) => ({ ...project, repoPath: shop })),
      workflows: base.workflows.map((workflow) => ({ ...workflow, steps: workflow.steps.filter((step) => step.role === "dev") })),
      repositorySettings: base.repositorySettings.map((settings) => ({ ...settings, landing: "pr" as const })),
    };
    const events: RunEvent[] = Array.from({ length: COMMAND_COUNT }, (_, index) => [
      { kind: "tool-call" as const, toolUseId: `t${index}`, toolName: "Bash", inputSummary: JSON.stringify({ command: `node check-${index + 1}.mjs` }) },
      { kind: "tool-result" as const, toolUseId: `t${index}`, isError: false, summary: "x".repeat(900) },
    ]).flat();
    let sentBody = "";
    const createPullRequest = vi.fn(async (_repoPath: string, input: { bodyFile: string }) => {
      sentBody = readFileSync(input.bodyFile, "utf8");
      return "https://example.invalid/pr/1";
    });
    const { orchestrator, started } = await createFleetIn(root, {
      store: { load: async () => state, save: async () => undefined },
      runLog: { append: () => undefined, close: async () => undefined, read: async () => events },
      landingGit: { createPullRequest, commitAll: async () => true },
    });
    const { id } = await createTask(orchestrator);
    await vi.waitFor(() => expect(started).toHaveLength(1), LANDING_TIMEOUT_MS);
    mkdirSync(join(root, id, "proof"), { recursive: true });
    writeFileSync(join(root, id, "proof", "proof.md"), `# Bằng chứng\n\n## Cần người làm\n\n${BOXES.map((box) => `- ${box}`).join("\n")}\n`);
    started[0]?.succeed();
    await vi.waitFor(() => {
      const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
      expect(`${task?.stage} ${task?.failureReason ?? ""}`).toBe("done ");
    }, LANDING_TIMEOUT_MS);

    const proof = readFileSync(join(root, id, "proof.md"), "utf8");
    report("description given to gh pr create", sentBody);
    console.log(`proof.md: ${proof.length} characters, ${countOf(proof, "  - `node check-")} command line(s)`);
    expect(proof.length).toBeGreaterThan(GITHUB_LIMIT);
    expect(countOf(proof, "  - `node check-")).toBe(COMMAND_COUNT);
    expect(createPullRequest).toHaveBeenCalledTimes(1);
    expectWellFormed(sentBody);
    expect(sentBody).toContain(`node check-${COMMAND_COUNT}.mjs`);
    expect(sentBody).toContain("older command(s) left out");
  }, 3 * LANDING_TIMEOUT_MS);
});

describe("landing a task that changed two repositories", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "agent-fleet-two-repositories-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

  it("puts the box of a changed test only on the pull request of its own repository", async () => {
    const boxOf = (repository: string) => suspectTodoOf(`${repository}: \`test/cart.test.ts\` (existing test changed)`);
    const shared = "[before-merge] Thêm khoá vào máy chủ";
    const base = await createStateWithTasks(root, [{}]);
    const repositories = [["p1", "demo"], ["p2", "api"]] as const;
    const state = {
      ...base,
      tasks: [],
      projects: repositories.map(([id, name]) => ({ id, name, repoPath: createRepository(root, name) })),
      workspaces: [{ id: "w1", name: "Shop", rootPath: root, repos: repositories.map(([projectId]) => ({ projectId, role: "code", hint: "" })), sharedSkills: [], contextPath: null, claudeMdExcludes: [] }],
      agents: [...base.agents, { id: "planner", name: "Planner", role: "plan" as const, model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] }],
      workflows: base.workflows.map((workflow) => ({ ...workflow, steps: [{ role: "plan" as const, agentId: "planner", waitForApproval: false }, ...workflow.steps.filter((step) => step.role === "dev")] })),
      repositorySettings: repositories.flatMap(([projectId]) => base.repositorySettings.map((settings) => ({ ...settings, projectId, landing: "pr" as const }))),
    };
    const sent = new Map<string, string>();
    const createPullRequest = async (repoPath: string, input: { bodyFile: string }) => {
      sent.set(basename(repoPath), readFileSync(input.bodyFile, "utf8"));
      return `https://example.invalid/${basename(repoPath)}/pull/1`;
    };
    const { orchestrator, started } = await createFleetIn(root, { store: { load: async () => state, save: async () => undefined }, landingGit: { createPullRequest, commitAll: async () => true } });
    const { id } = await createTask(orchestrator);
    await vi.waitFor(() => expect(started).toHaveLength(1), LANDING_TIMEOUT_MS);
    writeFileSync(join(root, id, "plan.md"), "# Plan\n\nChange both.\n");
    writeFileSync(join(root, id, "order.json"), JSON.stringify({ order: [["demo", "api"]] }));
    started[0]?.succeed();
    await vi.waitFor(() => expect(started).toHaveLength(3), LANDING_TIMEOUT_MS);
    mkdirSync(join(root, id, "proof"), { recursive: true });
    writeFileSync(join(root, id, "proof", "proof.md"), `# Bằng chứng\n\n## Cần người làm\n\n${[boxOf("demo"), boxOf("api"), shared].map((box) => `- ${box}`).join("\n")}\n`);
    for (const developer of started.slice(1)) {
      developer.input.onEvent({ kind: "assistant-text", text: "Goal set: both are changed" });
      developer.succeed("Both are changed.\n\nGoal: met");
    }
    const task = () => orchestrator.listTasks().find((candidate) => candidate.id === id);
    await vi.waitFor(() => expect(`${task()?.stage} ${task()?.failureReason ?? ""}`).toBe("done "), LANDING_TIMEOUT_MS);

    expect([...sent.keys()].sort()).toEqual(["api", "demo"]);
    for (const [name, other] of [["demo", "api"], ["api", "demo"]] as const) {
      expect(openBoxesOf(sent.get(name) ?? "")).toEqual(expect.arrayContaining([boxOf(name), shared]));
      expect(openBoxesOf(sent.get(name) ?? "")).not.toContain(boxOf(other));
      const landing = task()?.landings.find(({ prUrl }) => prUrl?.includes(`/${name}/`));
      expect(landing?.pullRequest?.setupTodos).toContain(boxOf(name));
      expect(landing?.pullRequest?.setupTodos).not.toContain(boxOf(other));
    }
  }, 3 * LANDING_TIMEOUT_MS);
});
