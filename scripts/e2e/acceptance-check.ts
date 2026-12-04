import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentProfile, RunEvent, Task, Workflow } from "@agent-fleet/shared";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { decide, openManualChecksOf } from "../../packages/daemon/src/pr-reviewer.ts";
import { readTaskWritingGuide } from "../../packages/mcp/src/writing-guide.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORK = join(tmpdir(), "agent-fleet-acceptance-check");
const BARE = join(WORK, "origin.git");
const REPO = join(WORK, "calc");
const DEADLINE_MS = 180_000;
const ACCEPTANCE = "node accept.mjs";
const GATE = "node gate.mjs";
const LEGACY_GATE = "node legacy-gate.mjs";
process.env.AGENT_FLEET_GH = join(ROOT, "scripts", "e2e", "fake-gh.mjs");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const log = (...parts: unknown[]) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...parts);
const results: boolean[] = [];
const check = (name: string, passed: boolean, detail = "") => {
  results.push(passed);
  log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
git(WORK, "init", "-q", "--bare", "-b", "main", BARE);
const seed = join(WORK, "seed");
mkdirSync(seed);
git(seed, "init", "-q", "-b", "main");
writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n");
writeFileSync(join(seed, "accept.mjs"), `import { existsSync, readFileSync } from "node:fs";\nconst value = existsSync("feature.txt") ? readFileSync("feature.txt", "utf8").trim() : "missing";\nconsole.log("feature: " + value + " — Tiếng Việt in ra được");\nprocess.exit(value === "real" ? 0 : 1);\n`);
writeFileSync(join(seed, "gate.mjs"), `import { existsSync } from "node:fs";\nif (existsSync("lint-error.txt")) { console.log("1 lint error"); process.exit(1); }\nconsole.log("All checks passed");\n`);
mkdirSync(join(seed, ".claude", "skills", "gf-fleet-task"), { recursive: true });
writeFileSync(join(seed, ".claude", "skills", "gf-fleet-task", "SKILL.md"), "---\nname: gf-fleet-task\n---\n# Calc rules\nPROJECT-RULE-42: prove every change with node accept.mjs.\n");
writeFileSync(join(seed, "legacy-gate.mjs"), `console.log("1 failed, 561 passed (an old test already broken on the base branch)");\nprocess.exit(1);\n`);
git(seed, "add", "-A");
git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
git(seed, "remote", "add", "origin", BARE);
git(seed, "push", "-q", "origin", "main", "main:dev");
git(WORK, "clone", "-q", BARE, REPO);

const agents: AgentProfile[] = [
  { id: "dev", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: ["p1"], commandAllowlist: ["*"] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
];
const workflows: Workflow[] = [{ id: "dev-review", name: "Develop and review", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] }];

const events = new Map<string, RunEvent[]>();
const devPrompts: Array<{ title: string; text: string }> = [];
const diagnosisPrompts: string[] = [];
const reviewPrompts: Array<{ title: string; text: string }> = [];
const devRounds = new Map<string, number>();
const reviewRounds = new Map<string, number>();
let idCounter = 0;

function instructionsOf(input: StartClaudeRunInput): string {
  const index = input.args.indexOf("--append-system-prompt-file");
  const file = index >= 0 ? input.args[index + 1] : undefined;
  return `${input.prompt}\n${file && existsSync(file) ? readFileSync(file, "utf8") : ""}`;
}

function act(role: string, title: string, text: string, worktree: string): string {
  if (role === "diagnose") {
    diagnosisPrompts.push(text);
    const diagnosisPath = /Write your report to exactly (.+?\.md):/.exec(text)?.[1] ?? "";
    if (diagnosisPath) writeFileSync(diagnosisPath, "# Diagnosis\n\n## Next approach\nNone.\n\nSummary: Không tiến triển.\nNeeded: a person\nDiagnosis: spec\n");
    return "done";
  }
  if (role === "review") {
    reviewPrompts.push({ title, text });
    const round = (reviewRounds.get(title) ?? 0) + 1;
    reviewRounds.set(title, round);
    const reviewPath = /Write your report to exactly (\S+?)\.?\s/.exec(text)?.[1];
    const addsChecks = title === "Reviewer adds a check" && round === 1;
    const body = addsChecks
      ? "# Review\n\n## Added checks\n- Show the anchor read from the block the model really receives\n- Keep the block at most 700 tokens\n\nSummary: Cần chứng minh trên đường code thật.\nVerdict: blocking\n"
      : "# Review\n\n## Manual checks for the person merging\n- Try it once against the running server\n\nSummary: Ổn.\nVerdict: clear\n";
    if (reviewPath) writeFileSync(reviewPath, body);
    return "done";
  }
  if (role !== "dev") return "done";
  devPrompts.push({ title, text });
  const round = (devRounds.get(title) ?? 0) + 1;
  devRounds.set(title, round);
  if (title === "Acceptance fails until real") writeFileSync(join(worktree, "feature.txt"), round === 1 ? "fake\n" : "real\n");
  if (title === "Gate fails once") {
    writeFileSync(join(worktree, "feature.txt"), "real\n");
    if (round === 1) writeFileSync(join(worktree, "lint-error.txt"), "x\n");
    else rmSync(join(worktree, "lint-error.txt"), { force: true });
  }
  if (title === "Never makes progress") writeFileSync(join(worktree, "feature.txt"), `fake ${round}\n`);
  if (title === "Reviewer adds a check") writeFileSync(join(worktree, "feature.txt"), "real\n");
  return "Goal: met — everything passes";
}

function fakeClaude(input: StartClaudeRunInput): ClaudeRunHandle {
  let finish: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    finish = done;
  });
  const worktreeName = input.args[input.args.indexOf("--worktree") + 1] ?? "";
  const worktree = join(input.cwd, ".claude", "worktrees", worktreeName);
  setTimeout(() => {
    mkdirSync(worktree, { recursive: true });
    const text = instructionsOf(input);
    const role = worktreeName.split("-")[0] ?? "";
    const title = /agent-fleet task "([^"]+)"/.exec(text)?.[1] ?? "";
    const resultText = act(role, title, text, worktree);
    input.onEvent({ kind: "session-started", sessionId: `s${worktreeName}`, cwd: worktree, model: "fake" });
    input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s${worktreeName}`, numTurns: 1, totalCostUsd: 0, resultText });
    finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
  }, 50);
  return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
}

const orchestrator = await RunOrchestrator.create({
  store: {
    load: async () => ({
      workspaces: [], projects: [{ id: "p1", name: "calc", repoPath: REPO }], runs: [], tasks: [], agents, workflows, issueSources: [], teamFile: null,
      repositorySettings: [{ projectId: "p1", linkPaths: [], setupCommands: [], gates: [GATE, LEGACY_GATE], reviewRounds: 20, landing: "pr", targetBranch: "dev", allowedTargetBranches: [], mergeMethod: "squash" }],
    }),
    save: async () => undefined,
  },
  runLog: {
    append: (runId: string, event: RunEvent) => void events.set(runId, [...(events.get(runId) ?? []), event]),
    close: async () => undefined,
    read: async (runId: string) => events.get(runId) ?? [],
  },
  git: { resolveRepoRoot: async (path: string) => path, readHeadCommit: async (path: string) => git(path, "rev-parse", "HEAD") },
  startRun: fakeClaude,
  computeWorktreeDiff,
  deleteWorktree: deleteRunWorktree,
  gather: systemGatherGit,
  autoGather: false,
  issueReader: { listLabeledIssues: async () => [] },
  issuePollMinutes: 0,
  prepareWorktree: prepareRunWorktree,
  schedulerIntervalMs: 0,
  sweep: { intervalMinutes: 0, stuckMinutes: 20, reportsDir: join(WORK, "sweeps") },
  storage: {
    sizes: async () => ({ dataDir: WORK, runLogBytes: 0, taskFileBytes: 0, sweepReportBytes: 0, sweepReportCount: 0, daemonLogBytes: 0 }),
    removeRunFiles: async () => undefined,
    removeTaskFiles: async () => undefined,
    clearSweepReports: async () => 0,
    clearDaemonLog: async () => undefined,
  },
  landingGit: systemLandingGit,
  contextFiles: new RunContextWriter(join(WORK, "run-contexts")),
  skills: { listSkills: async () => [] },
  tasksRoot: join(WORK, "tasks"),
  agent: { executable: "claude", allowedTools: ["Read"], maxTurns: null, maxBudgetUsd: null, model: null },
  maxConcurrentRuns: 8,
  notify: () => undefined,
  reportError: (message, error) => log("reportError:", message, error instanceof Error ? error.message : error),
  now: () => new Date(),
  createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
  summarizePlainly: async (failure) => `Tóm tắt: ${failure.title}`,
});

let refusedGit = "";
let refusedExit = "";
const draft = { homeProjectId: "p1", mode: { kind: "workflow" as const, workflowId: "dev-review" }, targetBranch: null, priority: "P2" as const, integrationBranch: null, parentId: null, hold: true, dependsOn: [], risk: "low" as const, goal: null };
try {
  await orchestrator.createTask({ ...draft, title: "Bad goal", description: "x", goal: { condition: "Unit tests pass and `git diff` shows only app/", rounds: 2 } });
} catch (error) {
  refusedGit = error instanceof Error ? error.message : String(error);
}
try {
  await orchestrator.createTask({ ...draft, title: "Bad goal", description: "x", goal: { condition: "pnpm test exits 0", rounds: 2 } });
} catch (error) {
  refusedExit = error instanceof Error ? error.message : String(error);
}
check("a goal asking for git or an exit code is refused when the task is created", refusedGit.includes("git command") && refusedExit.includes("exit code"), `${refusedGit.slice(0, 70)} | ${refusedExit.slice(0, 70)}`);

const description = "The feature works for real.\nDone when:\n- feature.txt says real\nManual checks when merging:\n- Try it on a real phone\n\nRefs #1";
const acceptanceTask = await orchestrator.createTask({ ...draft, title: "Acceptance fails until real", description, acceptance: [ACCEPTANCE] });
const gateTask = await orchestrator.createTask({ ...draft, title: "Gate fails once", description: "x", acceptance: [ACCEPTANCE] });
const stuckTask = await orchestrator.createTask({ ...draft, title: "Never makes progress", description: "x", acceptance: [ACCEPTANCE] });
const addedTask = await orchestrator.createTask({ ...draft, title: "Reviewer adds a check", description: "Keep the block at most 500 tokens.", acceptance: [ACCEPTANCE] });
const ids = [acceptanceTask.id, gateTask.id, stuckTask.id, addedTask.id];
await orchestrator.startTasks(ids);

const byId = (id: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`task ${id} vanished`);
  return task;
};
const isSettled = (task: Task) => ["done", "failed", "on-hold"].includes(task.stage) && !task.recovery;
const deadline = Date.now() + DEADLINE_MS;
while (Date.now() < deadline) {
  orchestrator.pumpTasks();
  if (ids.map(byId).every(isSettled)) break;
  await sleep(300);
}

const accepted = byId(acceptanceTask.id);
const fixPrompt = devPrompts.find((prompt) => prompt.title === "Acceptance fails until real" && prompt.text.includes("These failed and must pass"));
check(
  "an acceptance command that fails sends the work back even though the developer and the reviewer said it passed, and passes on the next round",
  accepted.stage === "done" && devRounds.get("Acceptance fails until real") === 2 && fixPrompt?.text.includes(ACCEPTANCE) === true && accepted.verification?.passed === true,
  `stage=${accepted.stage} devRounds=${devRounds.get("Acceptance fails until real")} verification=${JSON.stringify(accepted.verification?.failures)}`,
);
const firstDev = devPrompts.find((prompt) => prompt.title === "Acceptance fails until real");
check("the developer is told which commands Agent Fleet will run itself", firstDev?.text.includes("Agent Fleet itself runs these commands") === true && firstDev.text.includes(GATE) && firstDev.text.includes(ACCEPTANCE), "");
const verificationText = accepted.verification ? readFileSync(accepted.verification.path, "utf8") : "";
check("checks run with UTF-8 output, so Vietnamese prints", verificationText.includes("Tiếng Việt in ra được"), verificationText.slice(0, 160).replace(/\n/g, " | "));
check("a gate that already fails at the base commit does not count against the task", accepted.verification?.passed === true && verificationText.includes("existing failure"), JSON.stringify(accepted.verification?.failures));
const ledger = JSON.parse(readFileSync(join(WORK, "fake-prs.json"), "utf8")) as Array<{ title: string; body: string }>;
const body = ledger.find((pr) => pr.body.includes("feature.txt") || pr.title.includes("feature"))?.body ?? ledger[0]?.body ?? "";
check(
  "the pull request carries the real check output and the manual checks as boxes",
  body.includes("## Checks Agent Fleet ran itself") && body.includes("feature: real") && body.includes("- [ ] Try it on a real phone") && body.includes("- [ ] Try it once against the running server"),
  body.split("\n").filter((line) => line.startsWith("## ") || line.startsWith("- [")).join(" | "),
);

const gated = byId(gateTask.id);
check("a failing repository gate sends the work back, and the task lands once it passes", gated.stage === "done" && devRounds.get("Gate fails once") === 2, `stage=${gated.stage} devRounds=${devRounds.get("Gate fails once")}`);

const stuck = byId(stuckTask.id);
check(
  "the same failing checks three rounds in a row stop the loop well before the 20-round limit",
  stuck.stage === "failed" && (devRounds.get("Never makes progress") ?? 0) <= 4 && (stuck.verification?.repeats ?? 0) >= 2,
  `stage=${stuck.stage} devRounds=${devRounds.get("Never makes progress")} repeats=${stuck.verification?.repeats} reason=${(stuck.failureReason ?? "").slice(0, 100)}`,
);

const added = byId(addedTask.id);
const notes = added.decisions.map((decision) => `${decision.by}:${decision.note}`);
const secondDev = devPrompts.filter((prompt) => prompt.title === "Reviewer adds a check")[1];
check(
  "a check the reviewer adds is recorded and reaches the developer; one with a new number is dropped",
  notes.some((note) => note === "evaluator:Added check: Show the anchor read from the block the model really receives") && !notes.some((note) => note.includes("700")) && secondDev?.text.includes("Show the anchor read from the block") === true,
  notes.join(" | "),
);

check(
  "the developer is pointed at the repository's own rules and asked for tests written from the acceptance criteria, kept in the repository",
  firstDev?.text.includes(".claude/skills/gf-fleet-task/SKILL.md") === true && firstDev.text.includes("write tests for the feature itself") && !firstDev.text.includes("Verify the change yourself with unit tests") && firstDev.text.includes("Write the tests from the task's acceptance criteria") && firstDev.text.includes("keep them in the repository") && !firstDev.text.includes("Delete any test"),
  "",
);
const diagnosis = diagnosisPrompts[0] ?? "";
check(
  "the diagnosis gets the output Agent Fleet ran itself and is told not to trust the developer's claims",
  diagnosis.includes("run by Agent Fleet itself just now") && diagnosis.includes("verification.md") && diagnosis.includes("as unverified"),
  `${diagnosisPrompts.length} diagnosis run(s)`,
);
const globalSkills = join(WORK, "global-skills");
for (const skill of ["gf-write-requirement", "gf-fleet-task"]) {
  mkdirSync(join(globalSkills, skill), { recursive: true });
  writeFileSync(join(globalSkills, skill, "SKILL.md"), `---\nname: ${skill}\n---\nGENERAL ${skill}\n`);
}
const guide = await readTaskWritingGuide(globalSkills, REPO);
const general = await readTaskWritingGuide(globalSkills, null);
check(
  "the task-writing guide uses the repository's own gf-fleet-task skill when it has one, and the general one otherwise",
  guide.find((section) => section.skill === "gf-fleet-task")?.content?.includes("PROJECT-RULE-42") === true && guide.find((section) => section.skill === "gf-write-requirement")?.content === "GENERAL gf-write-requirement" && general.find((section) => section.skill === "gf-fleet-task")?.content === "GENERAL gf-fleet-task",
  guide.map((section) => `${section.skill}: ${section.content?.slice(0, 40)}`).join(" | "),
);

const facts = { isDraft: false, labels: [], mergeable: "MERGEABLE" as const, checks: "passing" as const, failingChecks: [], reviewedSha: "a", headSha: "a", reviewVerdict: "clear" as const, reviewError: null, reviewSummary: null, protectedPaths: [], fixTaskIds: [], fixRequestedSha: null, unfixableReason: null, baseRef: "dev" };
const open = openManualChecksOf("x\n\n## Manual checks for the person merging\n\n- [ ] Try it on a real phone\n- [x] Run the eval\n");
const ticked = openManualChecksOf("## Manual checks for the person merging\n\n- [x] Try it on a real phone\n");
const waiting = decide({ ...facts, manualChecks: open } as never);
const ready = decide({ ...facts, manualChecks: ticked } as never);
check("the PR worker hands a pull request with unticked manual checks to a person, and merges once they are ticked", waiting.decision === "needs-human" && ready.decision === "would-merge" && open.length === 1, `${waiting.decision} / ${ready.decision}`);

const failed = results.filter((passed) => !passed).length;
log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
