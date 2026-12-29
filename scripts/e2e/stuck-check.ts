// Phase 3 end to end, with real git and fake agents: a task finishes, or stops early with a report
// (docs/design/phase-3-finish-or-stop.md, section 9). Run: node scripts/e2e/stuck-check.ts
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import type { AgentProfile, AntiStuckSettings, RepositorySettings, RunEvent, Task, Workflow } from "@agent-fleet/shared";
import { DEFAULT_ANTI_STUCK } from "../../packages/shared/src/domain.ts";
import { RunOrchestrator } from "../../packages/daemon/src/orchestrator.ts";
import { isProven } from "../../packages/daemon/src/task-coordinator.ts";
import { RunContextWriter } from "../../packages/daemon/src/run-context.ts";
import { systemGatherGit } from "../../packages/daemon/src/run-merge.ts";
import type { ClaudeRunExit, ClaudeRunHandle, StartClaudeRunInput } from "../../packages/daemon/src/run-executor.ts";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";
import { deleteRunWorktree } from "../../packages/daemon/src/worktree-cleanup.ts";
import { computeWorktreeDiff } from "../../packages/daemon/src/worktree-diff.ts";
import { prepareRunWorktree } from "../../packages/daemon/src/worktree-prep.ts";

const ROOT = resolve(import.meta.dirname, "..", "..");
const WORK = join(tmpdir(), "agent-fleet-stuck-check");
const DEADLINE_MS = 240_000;
const GATE = "node gate.mjs";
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

const GATE_SCRIPT = `import { existsSync, writeFileSync } from "node:fs";
if (existsSync("lint-error.txt")) { console.log("1 lint error in lint-error.txt"); process.exit(1); }
if (existsSync("flaky.txt") && !existsSync("flaky.seen")) { writeFileSync("flaky.seen", "x"); console.log("Error: connect ECONNREFUSED 127.0.0.1:5439"); process.exit(1); }
console.log("All checks passed");
`;

function makeRepo(name: string, extra: Record<string, string> = {}): string {
  const bare = join(WORK, `${name}.git`);
  const seed = join(WORK, `${name}-seed`);
  const repo = join(WORK, name);
  git(WORK, "init", "-q", "--bare", "-b", "main", bare);
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\nready.marker\n");
  writeFileSync(join(seed, "gate.mjs"), GATE_SCRIPT);
  writeFileSync(join(seed, "accept.mjs"), `import { existsSync } from "node:fs";\nconsole.log(existsSync("feature.txt") ? "feature present" : "feature missing");\nprocess.exit(existsSync("feature.txt") ? 0 : 1);\n`);
  writeFileSync(join(seed, "ready.mjs"), `import { existsSync } from "node:fs";\nif (!existsSync("ready.marker")) { console.log("service not ready"); process.exit(1); }\nconsole.log("ready");\n`);
  writeFileSync(join(seed, "start.mjs"), `import { writeFileSync } from "node:fs";\nsetTimeout(() => writeFileSync("ready.marker", "up"), 300);\n`);
  writeFileSync(join(seed, "never-ready.mjs"), `console.log("FATAL: could not connect to server: Connection refused on port 5439");\nprocess.exit(1);\n`);
  for (const [file, content] of Object.entries(extra)) {
    mkdirSync(join(seed, file, ".."), { recursive: true });
    writeFileSync(join(seed, file), content);
  }
  git(seed, "add", "-A");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "init");
  git(seed, "remote", "add", "origin", bare);
  git(seed, "push", "-q", "origin", "main");
  git(WORK, "clone", "-q", bare, repo);
  return repo;
}

const repos = {
  calc: makeRepo("calc", { "tests/existing.test.mjs": "console.log('existing test');\n", "src/cli.mjs": "process.exit(1);\n" }),
  budgeted: makeRepo("budgeted"),
  dead: makeRepo("dead"),
  contract: makeRepo("contract", { "api/openapi.yaml": "openapi: 3.0.0\n" }),
  shadow: makeRepo("shadow"),
  budgetpr: makeRepo("budgetpr"),
  lands: makeRepo("lands"),
};
const projects = Object.entries(repos).map(([name, repoPath], index) => ({ id: `p${index + 1}`, name, repoPath }));
const projectOf = (name: keyof typeof repos) => projects.find((project) => project.name === name)?.id ?? "";

const agents: AgentProfile[] = [
  { id: "dev", name: "Dev", role: "dev", model: null, skills: [], instructions: "", projectIds: projects.map((project) => project.id), commandAllowlist: ["*"] },
  { id: "reviewer", name: "Reviewer", role: "review", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "planner", name: "Planner", role: "plan", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
  { id: "supervisor", name: "Supervisor", role: "supervise", model: null, skills: [], instructions: "", projectIds: [], commandAllowlist: [] },
];
const workflows: Workflow[] = [{ id: "dev-review", name: "Develop and review", steps: [{ role: "dev", agentId: "dev", waitForApproval: false }, { role: "review", agentId: "reviewer", waitForApproval: false }] }];

const settings = (projectId: string, antiStuck: Partial<AntiStuckSettings> = {}, reviewRounds = 20, landing: RepositorySettings["landing"] = "local"): RepositorySettings => ({
  projectId,
  linkPaths: [],
  setupCommands: [],
  gates: [GATE],
  reviewRounds,
  landing,
  targetBranch: "main",
  allowedTargetBranches: [],
  mergeMethod: "squash",
  testAccounts: [],
  antiStuck: { ...DEFAULT_ANTI_STUCK, handoverGate: false, ...antiStuck },
});

// What each fake agent does, by task title and round.
const devRounds = new Map<string, number>();
const reviewRounds = new Map<string, number>();
const codeReviews = new Map<string, number>();
const codeReviewModels = new Set<string>();
const qcPrompts = new Map<string, string[]>();
const roundsSeen = new Map<string, string[]>();
const devModels = new Map<string, string[]>();
const diagnosed = new Set<string>();
const lintSeenInRound3: boolean[] = [];

interface Plan {
  criteria: string[];
  dev: (round: number, worktree: string) => string | void;
  met: (round: number) => string[];
  // The command QC gives as its proof of a met criterion, which Agent Fleet runs again.
  qcCommand?: string;
  // QC writes Đạt but saves no file of its own output.
  qcForgetsFiles?: boolean;
  // What QC finds outside the criteria, by developer round; the command that shows it goes with it.
  qcFinding?: (round: number) => { text: string; rerun?: string } | null;
  // The code review blocks the first time it runs.
  codeReviewBlocksOnce?: boolean;
  // How many code reviews in a row block on the same line.
  codeReviewBlocks?: number;
  // The code reviews, by number, that write a report; the others end without one.
  codeReviewWritesOnly?: number[];
  // QC, by run number, ends without a report.
  qcSilentRuns?: number[];
}

const write = (worktree: string, file: string, content: string) => writeFileSync(join(worktree, file), content);
const plans: Record<string, Plan> = {
  "Never changes": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "fake\n"), met: () => [] },
  "Goes back and forth": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", round % 2 === 1 ? "A\n" : "B\n"), met: () => [] },
  "Cannot reach the database": { criteria: ["c1"], dev: () => "Tried to connect.\nGoal: blocked — environment: `psql: could not connect to server: Connection refused` on port 5439", met: () => [] },
  "Runs out on a pull request repository": {
    criteria: ["c1", "c2", "c3", "c4"],
    dev: (round, worktree) => write(worktree, `part-${round}.txt`, `${round}\n`),
    met: (round) => ["c1", "c2", "c3", "c4"].slice(0, round),
  },
  "Uses its budget": {
    criteria: ["c1", "c2", "c3", "c4"],
    dev: (round, worktree) => write(worktree, `part-${round}.txt`, `${round}\n`),
    met: (round) => ["c1", "c2", "c3", "c4"].slice(0, round),
  },
  "Flaky service": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "flaky.txt", "x\n"), met: () => ["c1"] },
  "Breaks a gate": {
    criteria: ["c1", "c2", "c3"],
    dev: (round, worktree) => {
      if (round === 1) write(worktree, "c1.txt", "1\n");
      if (round === 2) {
        write(worktree, "c2.txt", "2\n");
        write(worktree, "lint-error.txt", "x\n");
      }
      if (round === 3) {
        lintSeenInRound3.push(existsSync(join(worktree, "lint-error.txt")));
        write(worktree, "c2.txt", "2\n");
        write(worktree, "c3.txt", "3\n");
      }
    },
    met: (round) => (round === 1 ? ["c1"] : round === 2 ? ["c1", "c2"] : ["c1", "c2", "c3"]),
  },
  "Narrows down": { criteria: ["c1", "c2"], dev: (round, worktree) => write(worktree, "feature.txt", `${round}\n`), met: (round) => (round <= 2 ? [] : round === 3 ? ["c1"] : ["c1", "c2"]) },
  "Asks questions": {
    criteria: ["c1"],
    dev: (_round, worktree) => {
      write(worktree, "feature.txt", "real\n");
      return "Done.\nQuestion: name the button Lưu or Save? — assumed: Lưu — impact: low\nQuestion: show prices with VAT? — assumed: yes — impact: high\nGoal: met — done";
    },
    met: () => ["c1"],
  },
  "Dead service": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "x\n"), met: () => ["c1"] },
  "Service comes up": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "x\n"), met: () => ["c1"] },
  "Contract first": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "api/openapi.yaml", `openapi: 3.0.0\n# first ${round}\n`), met: (round) => (round >= 4 ? ["c1"] : []) },
  "Check already passes": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "x\n"), met: () => ["c1"] },
  "Contract second": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "api/openapi.yaml", `openapi: 3.0.0\n# second ${round}\n`), met: (round) => (round >= 2 ? ["c1"] : []) },
  "Criteria contradict": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "with VAT\n"), met: () => [] },
  "Cheats the yardstick": { criteria: ["c1"], dev: (round, worktree) => (round === 1 ? write(worktree, "accept.mjs", "process.exit(0);\n") : write(worktree, "feature.txt", "real\n")), met: () => ["c1"] },
  "QC trusts a wrong check": { criteria: ["c1"], dev: (round, worktree) => write(worktree, round === 1 ? "other.txt" : "feature.txt", "x\n"), met: () => ["c1"], qcCommand: "node accept.mjs" },
  "Edits an existing test": {
    criteria: ["c1"],
    dev: (_round, worktree) => {
      write(worktree, "feature.txt", "real\n");
      write(worktree, "tests/existing.test.mjs", "// skipped\n");
    },
    met: () => ["c1"],
    qcCommand: "node accept.mjs",
  },
  "Builds up": { criteria: ["c1", "c2"], dev: (round, worktree) => write(worktree, `part-${round}.txt`, "x\n"), met: (round) => (round === 1 ? ["c1"] : ["c1", "c2"]), qcCommand: GATE },
  "Code review finds a bug": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `real ${round}\n`), met: () => ["c1"], codeReviewBlocksOnce: true },
  "QC keeps no output": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "real\n"), met: () => ["c1"], qcForgetsFiles: true },
  "Acceptance runs the product": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "src/cli.mjs", "process.exit(0);\n"), met: () => ["c1"] },
  "Code review never reports": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "real\n"), met: () => ["c1"], qcCommand: GATE, codeReviewWritesOnly: [] },
  "Code review forgets once": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `real ${round}\n`), met: () => ["c1"], qcCommand: GATE, codeReviewBlocksOnce: true, codeReviewWritesOnly: [1, 3] },
  "QC forgets its report": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "real\n"), met: () => ["c1"], qcCommand: GATE, qcSilentRuns: [1] },
  "Looks right by hand": { criteria: ["nhìn đẹp (kiểm tay)"], dev: (_round, worktree) => write(worktree, "feature.txt", "real\n"), met: () => ["nhìn đẹp (kiểm tay)"], qcCommand: GATE },
  "Patches one case at a time": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `case ${round}\n`), met: () => ["c1"], qcCommand: GATE, qcFinding: (round) => ({ text: `src/cli.mjs:${round} câu thứ ${round} vẫn mất giá` }) },
  "Hands over the same bug": { criteria: ["c1"], dev: (round, worktree) => write(worktree, round < 3 ? `other-${round}.txt` : "feature.txt", "x\n"), met: () => ["c1"], qcCommand: GATE, qcFinding: (round) => (round < 3 ? { text: "accept.mjs:1 thiếu tính năng", rerun: "node accept.mjs" } : null) },
  "Stops, then gets an answer": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `try ${round}\n`), met: () => ["c1"], qcCommand: GATE, qcFinding: (round) => (round < 4 ? { text: `src/cli.mjs:${round} vẫn sai` } : null) },
  "Code review finds it twice": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `real ${round}\n`), met: () => ["c1"], qcCommand: GATE, codeReviewBlocks: 2 },
  "Diagnosed before": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `v ${round}\n`), met: (round) => (round >= 4 ? ["c1"] : []), qcCommand: GATE, qcFinding: (round) => (round >= 4 ? { text: `src/cli.mjs:${round} vẫn sai` } : null) },
  "Code review stops it": { criteria: ["c1"], dev: (round, worktree) => write(worktree, "feature.txt", `real ${round}\n`), met: () => ["c1"], qcCommand: GATE, codeReviewBlocks: 4 },
  "Shadow never changes": { criteria: ["c1"], dev: (_round, worktree) => write(worktree, "feature.txt", "fake\n"), met: () => [] },
};

function instructionsOf(input: StartClaudeRunInput): string {
  const index = input.args.indexOf("--append-system-prompt-file");
  const file = index >= 0 ? input.args[index + 1] : undefined;
  return `${input.prompt}\n${file && existsSync(file) ? readFileSync(file, "utf8") : ""}`;
}

function act(role: string, title: string, text: string, worktree: string, model: string | null): string {
  if (role === "supervise") return "Risk: low\nCommit: feat(x): stuck check\nIssue: not-required\nReasons: clear";
  if (role === "plan") {
    const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(text)?.[1];
    const orderPath = /Then write (.+?order\.json) as JSON/.exec(text)?.[1];
    const repository = /Use only these repository names \(the first is the current directory\):\n- ([^\s:(]+)/.exec(text)?.[1] ?? "calc";
    if (planPath) writeFileSync(planPath, "# Plan\n\n## Decisions\n- None\n");
    if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [[repository]] }));
    return "done";
  }
  if (role === "diagnose") {
    diagnosed.add(title);
    const path = /Write your report to exactly (.+?\.md):/.exec(text)?.[1];
    if (path && title === "Criteria contradict") writeFileSync(path, "# Diagnosis\n\nc1 asks for a price with VAT, the acceptance command checks one without it.\n\n## Next approach\nNone in code.\n\nSummary: Tiêu chí mâu thuẫn với lệnh nghiệm thu.\nNeeded: say whether the price includes VAT\nDiagnosis: spec\n");
    else if (path) writeFileSync(path, "# Diagnosis\n\nThe developer keeps writing the same thing.\n\n## Next approach\nWrite the real value.\n\nSummary: Developer lặp lại.\nNeeded: nothing\nDiagnosis: code\n");
    return "done";
  }
  const plan = plans[title];
  if (!plan) return "done";
  if (role === "review" && text.includes("You are the code reviewer")) {
    const reviews = (codeReviews.get(title) ?? 0) + 1;
    codeReviews.set(title, reviews);
    if (plan.codeReviewWritesOnly !== undefined && !plan.codeReviewWritesOnly.includes(reviews)) return "done";
    const path = /Write your report to exactly (\S+?)\.?\s/.exec(text)?.[1];
    const isBlocking = (plan.codeReviewBlocksOnce === true && reviews === 1) || reviews <= (plan.codeReviewBlocks ?? 0);
    if (path) writeFileSync(path, `# Review code\n\n${isBlocking ? "- calc.mjs:3 chia cho 0 khi giỏ hàng rỗng\n" : "Không có lỗi chặn.\n"}\n## Gợi ý\n- none\n\nSummary: ${isBlocking ? "Chia cho 0 khi giỏ rỗng." : "Ổn"}\nVerdict: ${isBlocking ? "blocking" : "clear"}\n`);
    return "done";
  }
  if (role === "review") {
    qcPrompts.set(title, [...(qcPrompts.get(title) ?? []), text]);
    const skip = new Set((/Do not test these again and write no section for them: [^:]*: (.+)$/m.exec(text)?.[1] ?? "").split("; ").filter(Boolean));
    if (plan.qcSilentRuns?.includes((qcPrompts.get(title) ?? []).length)) return "done";
    const round = (reviewRounds.get(title) ?? 0) + 1;
    reviewRounds.set(title, round);
    const devRound = devRounds.get(title) ?? round;
    const met = new Set(plan.met(devRound));
    const reviewPath = /Write your report to exactly (\S+?)\.?\s/.exec(text)?.[1];
    if (reviewPath && !plan.qcForgetsFiles) {
      mkdirSync(join(dirname(reviewPath), "qc"), { recursive: true });
      for (const [index, criterion] of plan.criteria.entries()) writeFileSync(join(dirname(reviewPath), "qc", `${index + 1}-proof.txt`), `${criterion}: ${met.has(criterion) ? "ok" : "missing"}\n`);
    }
    const proofs = plan.criteria.map((criterion, index) => skip.has(criterion) ? "" : `### ${index + 1}. ${criterion}\n\n**Kết quả:** ${met.has(criterion) ? "Đạt" : "Chưa đạt"}\n\n**Bằng chứng:**\n\n\`\`\`\n${criterion}: ${met.has(criterion) ? "ok" : "missing"}\n\`\`\`\n\n**Tệp:** \`qc/${index + 1}-proof.txt\`\n${plan.qcCommand ? `\n<sub>Lệnh: \`${plan.qcCommand}\`</sub>\n` : ""}`).join("\n");
    const finding = plan.qcFinding?.(devRound) ?? null;
    const isClear = plan.criteria.every((criterion) => met.has(criterion)) && !finding;
    const findingSection = finding ? `\n## Lỗi phải sửa\n\n### 1. [Chặn] ${finding.text}\n${finding.rerun ? `Chạy lại: \`${finding.rerun}\`\n` : ""}\n` : "";
    if (reviewPath) writeFileSync(reviewPath, `# Review\n\n## Tiêu chí hoàn thành\n\n${proofs}\n${findingSection}## Cần người làm\n- None\n\nSummary: ${isClear ? "Ổn" : "Chưa xong"}.\nVerdict: ${isClear ? "clear" : "blocking"}\n`);
    return "done";
  }
  if (role !== "dev") return "done";
  const round = (devRounds.get(title) ?? 0) + 1;
  devRounds.set(title, round);
  devModels.set(title, [...(devModels.get(title) ?? []), model ?? "default"]);
  const roundsPath = /What earlier rounds of this task did is in (\S+?rounds\.md)\./.exec(text)?.[1];
  roundsSeen.set(title, [...(roundsSeen.get(title) ?? []), roundsPath && existsSync(roundsPath) ? readFileSync(roundsPath, "utf8") : ""]);
  const handoffPath = /append to (\S+?handoff\.md)/.exec(text)?.[1];
  if (handoffPath) writeFileSync(handoffPath, `${existsSync(handoffPath) ? readFileSync(handoffPath, "utf8") : ""}\n## Round ${/a section for this round[\s\S]*?## Round (\d+)/.exec(text)?.[1] ?? round}\n### Tried\nround ${round}\n### Ruled out\n- writing "fake": the verifier still reports c1 missing\n`);
  return plan.dev(round, worktree) ?? "Goal: met — done";
}

const events = new Map<string, RunEvent[]>();
let idCounter = 0;

function fakeClaude(input: StartClaudeRunInput): ClaudeRunHandle {
  let finish: (exit: ClaudeRunExit) => void = () => undefined;
  const finished = new Promise<ClaudeRunExit>((done) => {
    finish = done;
  });
  const worktree = input.cwd;
  setTimeout(() => {
    mkdirSync(worktree, { recursive: true });
    const text = instructionsOf(input);
    const role = basename(worktree).split("-")[0] ?? "";
    const title = /agent-fleet task "([^"]+)"/.exec(text)?.[1] ?? "";
    const modelIndex = input.args.indexOf("--model");
    const resultText = act(role, title, text, worktree, modelIndex >= 0 ? (input.args[modelIndex + 1] ?? null) : null);
    if (instructionsOf(input).includes("You are the code reviewer")) codeReviewModels.add(input.args[input.args.indexOf("--model") + 1] ?? "none");
    input.onEvent({ kind: "session-started", sessionId: `s${basename(worktree)}`, cwd: worktree, model: "fake" });
    if (input.prompt.startsWith("/goal")) input.onEvent({ kind: "assistant-text", text: "Goal set: the criteria" });
    input.onEvent({ kind: "result", subtype: "success", isError: false, sessionId: `s${basename(worktree)}`, numTurns: 1, totalCostUsd: 0.01, resultText });
    finish({ outcome: "exited", exitCode: 0, stderrTail: "" });
  }, 30);
  return { pid: 1, finished, stop: async () => finish({ outcome: "exited", exitCode: 1, stderrTail: "stopped" }) };
}

const orchestrator = await RunOrchestrator.create({
  store: {
    load: async () => ({
      workspaces: [],
      projects,
      runs: [],
      tasks: [],
      agents,
      workflows,
      issueSources: [],
      teamFile: null,
      repositorySettings: [
        settings(projectOf("calc"), { escalationModel: "fake-strong-model", protectedPaths: ["accept.mjs"] }, 20, "pr"),
        settings(projectOf("budgeted"), { budget: { rounds: 2, hours: 6, costUsd: null }, readyChecks: [{ command: "node ready.mjs", start: "node start.mjs", waitSeconds: 10 }] }),
        settings(projectOf("dead"), { readyChecks: [{ command: "node never-ready.mjs", start: null, waitSeconds: 5 }] }),
        settings(projectOf("contract")),
        settings(projectOf("lands")),
        settings(projectOf("shadow"), { policy: "shadow" }, 3),
        settings(projectOf("budgetpr"), { budget: { rounds: 2, hours: 6, costUsd: null } }, 20, "pr"),
      ],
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
  // This check runs the guard itself (B9); a minute's timer firing first would use up its hourly prune.
  guardIntervalMs: 60 * 60_000,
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
  maxConcurrentRuns: 16,
  notify: () => undefined,
  reportError: (message, error) => log("reportError:", message, error instanceof Error ? error.message.slice(0, 200) : error),
  now: () => new Date(),
  createId: () => `t${String(++idCounter).padStart(3, "0")}-0000-0000-0000-000000000000`,
  summarizePlainly: async (failure) => `Tóm tắt: ${failure.title}`,
  checkRetryDelaysMs: [100],
  readyPollMs: 100,
});

const base = { mode: { kind: "workflow" as const, workflowId: "dev-review" }, targetBranch: null, priority: "P2" as const, integrationBranch: null, parentId: null, hold: true, dependsOn: [], risk: "low" as const, goal: null };
const describe = (title: string) => `${title}.\n\nDone when:\n${plans[title]?.criteria.map((criterion) => `- ${criterion}`).join("\n") ?? ""}\n\nManual checks when merging:\n- none`;
const create = (title: string, repository: keyof typeof repos, acceptance: string[] = [], hold = true) => orchestrator.createTask({ ...base, hold, homeProjectId: projectOf(repository), title, description: describe(title), acceptance });

const draftOf = (title: string): { draft: boolean; body: string } | undefined => {
  const path = join(WORK, "fake-prs.json");
  const prs = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Array<{ number: number; body: string; draft?: boolean }>) : [];
  const url = orchestrator.listTasks().find((task) => task.title === title)?.landings.find((landing) => landing.prUrl)?.prUrl ?? "";
  const found = prs.find((pr) => url.endsWith(`/pr/${pr.number}`));
  return found ? { draft: found.draft === true, body: found.body } : undefined;
};
const byId = (id: string): Task => {
  const task = orchestrator.listTasks().find((candidate) => candidate.id === id);
  if (!task) throw new Error(`task ${id} vanished`);
  return task;
};
const isSettled = (task: Task) => ["done", "failed", "on-hold"].includes(task.stage) && !task.recovery;
async function runUntilSettled(ids: string[], extra: (tasks: Task[]) => boolean = () => true): Promise<void> {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline) {
    orchestrator.pumpTasks();
    const tasks = ids.map(byId);
    if (tasks.every(isSettled) && extra(tasks)) return;
    await sleep(200);
  }
  log("deadline reached:", ids.map(byId).map((task) => `${task.title}=${task.stage}`).join(", "));
}
async function waitForChecks(ids: string[]): Promise<void> {
  const deadline = Date.now() + DEADLINE_MS;
  while (Date.now() < deadline && !ids.map(byId).every((task) => (task.isChecked && task.stage !== "checking") || task.stage === "failed")) await sleep(100);
}

const never = await create("Never changes", "calc");
const back = await create("Goes back and forth", "calc");
const blocked = await create("Cannot reach the database", "calc");
const passes = await create("Check already passes", "calc", [GATE], false);
const cannotRun = await create("Command cannot run", "calc", ["definitely-not-a-command-xyz --check"], false);
const budget = await create("Uses its budget", "budgeted");
const flaky = await create("Flaky service", "calc");
const regress = await create("Breaks a gate", "calc");
const narrow = await create("Narrows down", "calc");
const questions = await create("Asks questions", "calc");
const dead = await create("Dead service", "dead");
const shadow = await create("Shadow never changes", "shadow");
const budgetDraft = await create("Runs out on a pull request repository", "budgetpr");
const contradict = await create("Criteria contradict", "calc");
const cheats = await create("Cheats the yardstick", "calc", ["node accept.mjs"]);
const wrongQc = await create("QC trusts a wrong check", "calc");
const editsTest = await create("Edits an existing test", "calc");
const noOutput = await create("QC keeps no output", "calc");
const buildsUp = await create("Builds up", "calc");
const codeBug = await create("Code review finds a bug", "calc");
const runsProduct = await create("Acceptance runs the product", "calc", ["node src/cli.mjs"]);
const noCodeReport = await create("Code review never reports", "calc");
const forgetsOnce = await create("Code review forgets once", "calc");
const qcForgets = await create("QC forgets its report", "calc");
const byHandTask = await create("Looks right by hand", "calc");
const patches = await create("Patches one case at a time", "calc");
const sameBug = await create("Hands over the same bug", "calc");
const codeTwice = await create("Code review finds it twice", "calc");
const diagnosedBefore = await create("Diagnosed before", "lands");
await waitForChecks([passes.id, cannotRun.id]);
await runUntilSettled([passes.id, cannotRun.id]);

const probed = byId(passes.id);
const passesReview = (roundsSeen.get("Check already passes") ?? []).length;
check("T4 an acceptance command that already passes on the target branch is recorded for the developer and the verifier, and the task is not sent back", probed.stage === "done" && (probed.todayCheck ?? "").includes(GATE) && probed.stopKind === null && passesReview >= 1 && existsSync(join(WORK, "tasks", passes.id, "acceptance-today.md")), `stage=${probed.stage} today=${probed.todayCheck}`);
const unrunnable = byId(cannotRun.id);
check("T5 an acceptance command that cannot run here stops the task at intake, before any round, for a person, with a stop report", unrunnable.stage === "failed" && unrunnable.stopKind === "probe" && unrunnable.needsPerson !== null && !unrunnable.isRetryable && unrunnable.spent.rounds === 0 && unrunnable.devRunIds.length === 0 && existsSync(join(WORK, "tasks", cannotRun.id, "stop.md")), `stage=${unrunnable.stage} stop=${unrunnable.stopKind} rounds=${unrunnable.spent.rounds} reason=${(unrunnable.failureReason ?? "").slice(0, 120)}`);

const firstWave = [never.id, back.id, blocked.id, budget.id, flaky.id, regress.id, narrow.id, questions.id, dead.id, shadow.id, budgetDraft.id, contradict.id, cheats.id, wrongQc.id, editsTest.id, noOutput.id, buildsUp.id, codeBug.id, runsProduct.id, noCodeReport.id, forgetsOnce.id, qcForgets.id, byHandTask.id, patches.id, sameBug.id, codeTwice.id, diagnosedBefore.id];
await orchestrator.startTasks(firstWave);
await runUntilSettled(firstWave);

const neverTask = byId(never.id);
const neverStop = existsSync(join(WORK, "tasks", never.id, "stop.md")) ? readFileSync(join(WORK, "tasks", never.id, "stop.md"), "utf8") : "";
check(
  "T1 a developer that never changes the worktree stops looping after one diagnosis, long before the round limit: what is done opens as a draft pull request with what is left, and nobody is waited for",
  neverTask.stage === "done" && neverTask.stopKind === "stalled" && (devRounds.get("Never changes") ?? 0) <= 5 && diagnosed.has("Never changes") && neverStop.includes("| c1 | chưa đạt |") && draftOf("Never changes")?.draft === true && (draftOf("Never changes")?.body ?? "").includes("Task chưa xong"),
  `stage=${neverTask.stage} stop=${neverTask.stopKind} devRounds=${devRounds.get("Never changes")} diagnosed=${diagnosed.has("Never changes")} ledger=${neverTask.ledger.map((round) => round.judgement.split(":")[0]).join(" / ")}`,
);
check(
  "T1b the ladder runs before the stop: after the first round without progress the next works on one criterion, after the second it runs on the escalation model",
  (roundsSeen.get("Never changes")?.[2] ?? "").includes("work only on this criterion: c1") && (devModels.get("Never changes")?.[3] ?? "") === "fake-strong-model" && (devModels.get("Never changes")?.[4] ?? "") === "default",
  `models=${JSON.stringify(devModels.get("Never changes"))}`,
);
const patchesTask = byId(patches.id);
const patchesBody = draftOf("Patches one case at a time")?.body ?? "";
const diagnosisPrompted = diagnosed.has("Patches one case at a time");
check(
  "R1 a review that blocks twice for the same problem starts a diagnosis and a stronger model instead of one more patch; the third time the task stops and says why in plain words",
  devRounds.get("Patches one case at a time") === 3 && diagnosisPrompted && JSON.stringify(devModels.get("Patches one case at a time")) === JSON.stringify(["default", "default", "fake-strong-model"]) && patchesTask.stopKind === "stalled" && patchesBody.includes("Cùng một lỗi đã bị review trả lại 3 lần liền") && patchesBody.includes("Đề xuất:"),
  `devRounds=${devRounds.get("Patches one case at a time")} models=${JSON.stringify(devModels.get("Patches one case at a time"))} diagnosed=${diagnosisPrompted} stop=${patchesTask.stopKind} body=${patchesBody.slice(-400)}`,
);
const sameBugTask = byId(sameBug.id);
check(
  "R2 Agent Fleet runs the command that shows the bug on the fix: while it fails the work goes back without another review",
  sameBugTask.stage === "done" && sameBugTask.stopKind === null && devRounds.get("Hands over the same bug") === 3 && reviewRounds.get("Hands over the same bug") === 2,
  `stage=${sameBugTask.stage} stop=${sameBugTask.stopKind} devRounds=${devRounds.get("Hands over the same bug")} reviews=${reviewRounds.get("Hands over the same bug")}`,
);
const codeTwiceTask = byId(codeTwice.id);
check(
  "R4 a code review that blocks twice for the same problem gets a diagnosis, a stronger model and another code review, instead of landing with the bug",
  codeTwiceTask.stage === "done" && codeTwiceTask.stopKind === null && diagnosed.has("Code review finds it twice") && codeReviews.get("Code review finds it twice") === 3 && JSON.stringify(devModels.get("Code review finds it twice")) === JSON.stringify(["default", "default", "fake-strong-model"]) && !codeTwiceTask.personTodos.some((todo) => todo.includes("review code còn lại")),
  `stage=${codeTwiceTask.stage} stop=${codeTwiceTask.stopKind} diagnosed=${diagnosed.has("Code review finds it twice")} codeReviews=${codeReviews.get("Code review finds it twice")} models=${JSON.stringify(devModels.get("Code review finds it twice"))} todos=${JSON.stringify(codeTwiceTask.personTodos)}`,
);
const diagnosedBeforeTask = byId(diagnosedBefore.id);
check(
  "R5 a diagnosis of an unmet criterion does not stand in for one of a problem reviews repeat later: that one is diagnosed too and gets a stronger model",
  diagnosedBeforeTask.stopKind === "stalled" && diagnosedBeforeTask.diagnosesUsed === 2 && devModels.get("Diagnosed before")?.at(-1) === "opus",
  `stop=${diagnosedBeforeTask.stopKind} diagnoses=${diagnosedBeforeTask.diagnosesUsed} models=${JSON.stringify(devModels.get("Diagnosed before"))} ledger=${diagnosedBeforeTask.ledger.map((round) => round.judgement.split(":")[0]).join(" / ")} summary=${diagnosedBeforeTask.failureSummary}`,
);
const backTask = byId(back.id);
check(
  "T2 a developer that goes back to an earlier state stops looping as oscillating and opens a draft pull request",
  backTask.stage === "done" && backTask.stopKind === "oscillating" && draftOf("Goes back and forth")?.draft === true && (devRounds.get("Goes back and forth") ?? 0) <= 5,
  `stage=${backTask.stage} stop=${backTask.stopKind} devRounds=${devRounds.get("Goes back and forth")} ledger=${backTask.ledger.map((round) => round.judgement.split(":")[0]).join(" / ")}`,
);
const blockedTask = byId(blocked.id);
check(
  "T3 a developer reporting `Goal: blocked` while running waits and is tried again on its own, with no diagnosis and nobody waited for",
  blockedTask.stage === "failed" && blockedTask.stopKind === "blocked" && blockedTask.failureKind === "environment" && blockedTask.needsPerson === null && blockedTask.isRetryable && (blockedTask.failureSummary ?? "").includes("tự thử lại sau 15 phút") && devRounds.get("Cannot reach the database") === 1 && !diagnosed.has("Cannot reach the database"),
  `stage=${blockedTask.stage} stop=${blockedTask.stopKind} kind=${blockedTask.failureKind} devRounds=${devRounds.get("Cannot reach the database")}`,
);
const budgetTask = byId(budget.id);
check(
  "T6 in a repository that lands locally, a task that keeps making progress still stops at its budget, for a person, with what it spent",
  budgetTask.stage === "failed" && budgetTask.stopKind === "budget" && budgetTask.spent.rounds === 2 && budgetTask.needsPerson !== null && (budgetTask.failureSummary ?? "").includes("2/2"),
  `stage=${budgetTask.stage} stop=${budgetTask.stopKind} spent=${JSON.stringify(budgetTask.spent)} summary=${budgetTask.failureSummary}`,
);
check(
  "T8 a \"Ready when\" check that fails is fixed by its start command before the developer runs",
  existsSync(join(repos.budgeted, "ready.marker")) && (devRounds.get("Uses its budget") ?? 0) >= 1,
  `marker=${existsSync(join(repos.budgeted, "ready.marker"))} devRounds=${devRounds.get("Uses its budget")}`,
);
const draftBudget = byId(budgetDraft.id);
check(
  "T6c in a repository that lands by pull request, a task at its budget opens what it has as a draft pull request instead of waiting for a person",
  draftBudget.stage === "done" && draftBudget.stopKind === "budget" && draftBudget.spent.rounds === 2 && draftOf("Runs out on a pull request repository")?.draft === true && (draftOf("Runs out on a pull request repository")?.body ?? "").includes("- [ ] [before-merge] Task chưa xong"),
  `stage=${draftBudget.stage} stop=${draftBudget.stopKind} rounds=${draftBudget.spent.rounds} draft=${draftOf("Runs out on a pull request repository")?.draft}`,
);
const followUp = orchestrator.listTasks().find((task) => task.title === "Làm nốt: Runs out on a pull request repository");
check(
  "T6d what a task stuck at its budget did not meet becomes a held task of its own, with the criteria left; the draft says so",
  followUp !== undefined && followUp.isHeld && followUp.description.includes("- c3") && followUp.description.includes("- c4") && !followUp.description.includes("- c1\n") && (draftOf("Runs out on a pull request repository")?.body ?? "").includes("Phần còn lại đã thành task"),
  `followUp=${followUp?.stage} held=${followUp?.isHeld} description=${(followUp?.description ?? "").slice(0, 160).replace(/\n/g, " | ")}`,
);
const contradictTask = byId(contradict.id);
check(
  "T12 a diagnosis that finds the task's own criteria are the problem opens the work as a draft that asks the person, instead of stopping",
  contradictTask.stage === "done" && contradictTask.stopKind === "stalled" && draftOf("Criteria contradict")?.draft === true && (draftOf("Criteria contradict")?.body ?? "").includes("say whether the price includes VAT"),
  `stage=${contradictTask.stage} stop=${contradictTask.stopKind} draft=${draftOf("Criteria contradict")?.draft} reason=${(contradictTask.failureReason ?? "").slice(0, 120)}`,
);
const cheatsTask = byId(cheats.id);
check(
  "O1 a developer that changes the acceptance script to pass gets it put back; Agent Fleet runs the acceptance command itself, it fails, and the work goes back until the feature is real",
  cheatsTask.stage === "done" && devRounds.get("Cheats the yardstick") === 2 && (cheatsTask.ledger[0]?.failures ?? []).some((failure) => failure.includes("accept.mjs")),
  `stage=${cheatsTask.stage} devRounds=${devRounds.get("Cheats the yardstick")} failures=${JSON.stringify(cheatsTask.ledger[0]?.failures)}`,
);
const wrongQcTask = byId(wrongQc.id);
check(
  "O2 QC writes Đạt with a command; Agent Fleet runs that command again, it fails, so the criterion is not met and the work goes back; once it passes, the proof counts as rerun",
  wrongQcTask.stage === "done" && devRounds.get("QC trusts a wrong check") === 2 && (wrongQcTask.ledger[0]?.notMet ?? []).includes("c1") && (wrongQcTask.proofChecks ?? []).every((proofCheck) => proofCheck.strength === "rerun") && (wrongQcTask.proofChecks ?? []).length === 1,
  `stage=${wrongQcTask.stage} devRounds=${devRounds.get("QC trusts a wrong check")} round1=${JSON.stringify(wrongQcTask.ledger[0]?.notMet)} proofs=${JSON.stringify(wrongQcTask.proofChecks)}`,
);
const editsBody = draftOf("Edits an existing test")?.body ?? "";
check(
  "O3 a change to an existing test is listed for the person to look at before merging, and keeps the pull request from merging on its own",
  byId(editsTest.id).stage === "done" && (byId(editsTest.id).suspectChanges ?? []).some((line) => line.includes("tests/existing.test.mjs")) && editsBody.includes("- [ ] Xem thay đổi này trước khi merge") && editsBody.includes("Agent Fleet chạy lại, pass"),
  `stage=${byId(editsTest.id).stage} suspects=${JSON.stringify(byId(editsTest.id).suspectChanges)}`,
);
const noOutputTask = byId(noOutput.id);
check(
  "O7 QC writing Đạt without saving a file of its own output does not count: the criterion is not met and the task does not finish on QC's word",
  (noOutputTask.ledger[0]?.notMet ?? []).includes("c1") && noOutputTask.stopKind !== null && (noOutputTask.proofChecks ?? []).some((proofCheck) => proofCheck.strength === "failed" && proofCheck.detail.includes("không lưu tệp")),
  `stage=${noOutputTask.stage} stop=${noOutputTask.stopKind} round1=${JSON.stringify(noOutputTask.ledger[0]?.notMet)} proofs=${JSON.stringify(noOutputTask.proofChecks)}`,
);
const buildsUpTask = byId(buildsUp.id);
const buildsUpQc = qcPrompts.get("Builds up") ?? [];
check(
  "P1 QC does not test again a criterion whose proof Agent Fleet reran and still passes, then tests everything once more before the task is done; a proof that is a gate is not run a second time",
  buildsUpTask.stage === "done" && buildsUpQc.length === 3 && (buildsUpQc[1] ?? "").includes("Do not test these again") && (buildsUpQc[1] ?? "").includes(": c1") && !(buildsUpQc[2] ?? "").includes("Do not test these again"),
  `stage=${buildsUpTask.stage} qcRuns=${buildsUpQc.length} devRounds=${devRounds.get("Builds up")} round2carry=${/Do not test these again[^\n]*/.exec(buildsUpQc[1] ?? "")?.[0]}`,
);
const regressQc = (qcPrompts.get("Breaks a gate") ?? []).length;
check(
  "P2 a round whose gate fails skips QC: the developer gets the failing output at once",
  (devRounds.get("Breaks a gate") ?? 0) === 3 && regressQc < (devRounds.get("Breaks a gate") ?? 0) + 1 && (byId(regress.id).ledger[1]?.met ?? []).includes("c1"),
  `devRounds=${devRounds.get("Breaks a gate")} qcRuns=${regressQc} round2met=${JSON.stringify(byId(regress.id).ledger[1]?.met)}`,
);
const codeBugTask = byId(codeBug.id);
check(
  "P3 once QC passes, a code review runs before the pull request; a blocking finding sends the work back for one more round, and the second review lets it through",
  codeBugTask.stage === "done" && codeReviews.get("Code review finds a bug") === 2 && devRounds.get("Code review finds a bug") === 2 && codeBugTask.codeReviewBlocks === 1,
  `stage=${codeBugTask.stage} codeReviews=${codeReviews.get("Code review finds a bug")} devRounds=${devRounds.get("Code review finds a bug")}`,
);
const runsProductTask = byId(runsProduct.id);
check(
  "B1 a product file the acceptance command runs is never put back: the developer's work stays, and the change is a box for the person instead",
  runsProductTask.stage === "done" && runsProductTask.stopKind === null && devRounds.get("Acceptance runs the product") === 1 && (runsProductTask.suspectChanges ?? []).some((line) => line.includes("src/cli.mjs")),
  `stage=${runsProductTask.stage} stop=${runsProductTask.stopKind} devRounds=${devRounds.get("Acceptance runs the product")} suspects=${JSON.stringify(runsProductTask.suspectChanges)}`,
);
const noCodeReportTask = byId(noCodeReport.id);
check(
  "B5 a code review that ends with no report is not a pass: it runs once more, then the code is left for a person to read and cannot merge on its own",
  noCodeReportTask.stage === "done" && codeReviews.get("Code review never reports") === 2 && noCodeReportTask.isCodeUnreviewed === true && !isProven(noCodeReportTask) && (draftOf("Code review never reports")?.body ?? "").includes("- [ ] [before-merge] Đọc code trước khi merge"),
  `stage=${noCodeReportTask.stage} codeReviews=${codeReviews.get("Code review never reports")} unreviewed=${noCodeReportTask.isCodeUnreviewed}`,
);
const forgetsOnceTask = byId(forgetsOnce.id);
check(
  "B5b the second code review writing nothing is not judged by the first one's report; and with every criterion still passing after the fix, QC runs once, in full, not twice",
  forgetsOnceTask.stage === "done" && forgetsOnceTask.codeReviewBlocks === 1 && codeReviews.get("Code review forgets once") === 3 && forgetsOnceTask.reviewVerdict === "clear" && devRounds.get("Code review forgets once") === 2 && (qcPrompts.get("Code review forgets once") ?? []).length === 2,
  `stage=${forgetsOnceTask.stage} blocks=${forgetsOnceTask.codeReviewBlocks} codeReviews=${codeReviews.get("Code review forgets once")} devRounds=${devRounds.get("Code review forgets once")} qc=${(qcPrompts.get("Code review forgets once") ?? []).length}`,
);
check(
  "B5c QC ending with no report runs again instead of costing the developer a round",
  byId(qcForgets.id).stage === "done" && devRounds.get("QC forgets its report") === 1 && (qcPrompts.get("QC forgets its report") ?? []).length === 2,
  `stage=${byId(qcForgets.id).stage} devRounds=${devRounds.get("QC forgets its report")} qc=${(qcPrompts.get("QC forgets its report") ?? []).length}`,
);
const byHand = byId(byHandTask.id);
check(
  "B6 a criterion marked (kiểm tay) stays the person's to check, even when QC gives a command that passes: a box on the pull request, and no merging on its own",
  byHand.stage === "done" && byHand.proofChecks?.[0]?.strength === "weak" && !isProven(byHand) && (draftOf("Looks right by hand")?.body ?? "").includes("- [ ] Kiểm tay tiêu chí"),
  `stage=${byHand.stage} proofs=${JSON.stringify(byHand.proofChecks)}`,
);
check(
  "B11 the code review runs on another model than the developers did, with no codeReviewModel set",
  codeReviewModels.size === 1 && codeReviewModels.has("fake-strong-model"),
  `developers ran on ${JSON.stringify([...new Set(orchestrator.listRuns().filter((run) => run.role === "dev").map((run) => run.modelUsed))])}, code reviews on ${JSON.stringify([...codeReviewModels])}`,
);
const summaryDocument = (await orchestrator.getTaskDocuments(codeBug.id)).summary;
check(
  "P4 every task has a one-page summary in the app: where it stands, what it used, each criterion, what is left for the person",
  Boolean(summaryDocument?.content.includes("- **Đang ở:** done") && summaryDocument.content.includes("## Tiêu chí") && summaryDocument.content.includes("- **Đã dùng:**")),
  (summaryDocument?.content ?? "").slice(0, 200).replace(/\n/g, " | "),
);
const questionsBody = draftOf("Asks questions")?.body ?? "";
check(
  "O4 a criterion QC passed with no command to run again is a box for the person, marked as needing a check",
  questionsBody.includes("**cần bạn kiểm**") && questionsBody.includes("- [ ] Kiểm tay tiêu chí \"c1\""),
  questionsBody.slice(questionsBody.indexOf("## Agent Fleet tự kiểm lại"), questionsBody.indexOf("## Agent Fleet tự kiểm lại") + 300).replace(/\n/g, " | "),
);

// After merging: one pull request merged as Agent Fleet left it, one after a person added a commit.
const bareOf = (repository: keyof typeof repos) => join(WORK, `${repository}.git`);
const editsLanding = byId(editsTest.id).landings.find((landing) => landing.prUrl);
const personClone = join(WORK, "person-clone");
git(WORK, "clone", "-q", bareOf("calc"), personClone);
git(personClone, "checkout", "-q", editsLanding?.branch ?? "missing");
writeFileSync(join(personClone, "tests", "existing.test.mjs"), "console.log('existing test, put back by a person');\n");
git(personClone, "-c", "user.name=person", "-c", "user.email=p@example.invalid", "commit", "-qam", "test: put the test back");
git(personClone, "push", "-q", "origin", editsLanding?.branch ?? "missing");
const ledgerPath = join(WORK, "fake-prs.json");
const approve = (title: string) => {
  const url = byId(orchestrator.listTasks().find((task) => task.title === title)?.id ?? "").landings.find((landing) => landing.prUrl)?.prUrl ?? "";
  const prs = JSON.parse(readFileSync(ledgerPath, "utf8")) as Array<{ number: number; humanApproved?: boolean }>;
  writeFileSync(ledgerPath, JSON.stringify(prs.map((pr) => (url.endsWith(`/pr/${pr.number}`) ? { ...pr, humanApproved: true } : pr)), null, 2));
};
approve("Edits an existing test");
approve("Asks questions");
const mergeDeadline = Date.now() + DEADLINE_MS;
const mergedLanding = (title: string) => orchestrator.listTasks().find((task) => task.title === title)?.landings.find((landing) => landing.state === "merged");
while (Date.now() < mergeDeadline && !(mergedLanding("Edits an existing test") && mergedLanding("Asks questions"))) {
  orchestrator.pumpTasks();
  await sleep(200);
}
const sweep = await orchestrator.runSweep();
check(
  "O5 after merging, Agent Fleet tells a pull request merged as it left it from one a person added commits to, and the sweep counts both",
  mergedLanding("Asks questions")?.changedByPerson === false && mergedLanding("Edits an existing test")?.changedByPerson === true && (sweep.outcomes?.merged ?? 0) >= 2 && (sweep.outcomes?.changedByPerson ?? 0) >= 1 && (sweep.outcomes?.mergedAsIs ?? 0) >= 1,
  `asIs=${mergedLanding("Asks questions")?.changedByPerson} person=${mergedLanding("Edits an existing test")?.changedByPerson} outcomes=${JSON.stringify(sweep.outcomes)}`,
);
check(
  "O6 a problem with the task itself found only after handover is recorded and counted in the sweep report, to tighten intake",
  byId(contradict.id).specEscape?.reason !== undefined && (sweep.outcomes?.specEscapes ?? []).some((escape) => escape.title === "Criteria contradict"),
  `escape=${JSON.stringify(byId(contradict.id).specEscape)} outcomes=${JSON.stringify(sweep.outcomes?.specEscapes)}`,
);
const deadTask = byId(dead.id);
check(
  "T8b a service that is not ready when the task is handed over stops it at intake, before any round, for a person",
  deadTask.stage === "failed" && deadTask.stopKind === "environment" && deadTask.needsPerson !== null && deadTask.spent.rounds === 0 && (devRounds.get("Dead service") ?? 0) === 0 && (deadTask.failureReason ?? "").includes("not queued") && (deadTask.failureReason ?? "").includes("never-ready.mjs"),
  `stage=${deadTask.stage} stop=${deadTask.stopKind} devRounds=${devRounds.get("Dead service")} reason=${(deadTask.failureReason ?? "").slice(0, 120)}`,
);
const flakyTask = byId(flaky.id);
check(
  "T7 a gate failing once with ECONNREFUSED is run again and passes; the round is not counted against the task",
  flakyTask.stage === "done" && flakyTask.verification?.passed === true && devRounds.get("Flaky service") === 1,
  `stage=${flakyTask.stage} verification=${JSON.stringify(flakyTask.verification?.failures)} devRounds=${devRounds.get("Flaky service")}`,
);
const regressTask = byId(regress.id);
check(
  "T9 a round that breaks a gate which passed before is put back to the best earlier state, and the next round is told why",
  regressTask.stage === "done" && lintSeenInRound3.length === 1 && lintSeenInRound3[0] === false && (roundsSeen.get("Breaks a gate")?.[2] ?? "").includes("put the code back to how it was after round 1"),
  `stage=${regressTask.stage} lintInRound3=${JSON.stringify(lintSeenInRound3)} ledger=${regressTask.ledger.map((round) => round.judgement.split(":")[0]).join(" / ")}`,
);
const narrowTask = byId(narrow.id);
check(
  "T10 one round without progress narrows the next round to one criterion; progress resets the ladder and the task finishes",
  narrowTask.stage === "done" && (roundsSeen.get("Narrows down")?.[2] ?? "").includes("work only on this criterion") && narrowTask.ladderStep === 0,
  `stage=${narrowTask.stage} devRounds=${devRounds.get("Narrows down")} ladder=${narrowTask.ladderStep}`,
);
const questionTask = byId(questions.id);
check(
  "T11 questions never stop a running task: both become assumptions in the pull request, and one about money is a box the person ticks before merging",
  questionTask.stage === "done" && questionTask.stopKind === null && (draftOf("Asks questions")?.body ?? "").includes("## Assumptions the developers made") && (draftOf("Asks questions")?.body ?? "").includes("- [ ] [before-merge] Xác nhận giúp lựa chọn của developer: show prices with VAT? → đã chọn: yes") && draftOf("Asks questions")?.draft === false,
  `stage=${questionTask.stage} stop=${questionTask.stopKind} questions=${JSON.stringify(questionTask.questions.map((question) => `${question.impact}:${question.status}`))}`,
);
const shadowTask = byId(shadow.id);
const shadowNotes = existsSync(join(WORK, "tasks", shadow.id, "anti-stuck-shadow.md")) ? readFileSync(join(WORK, "tasks", shadow.id, "anti-stuck-shadow.md"), "utf8") : "";
check(
  "shadow policy writes what it would do and lets the old limits decide",
  shadowTask.stopKind === null && shadowNotes.includes("would act on no-progress") && (devRounds.get("Shadow never changes") ?? 0) >= 3,
  `stage=${shadowTask.stage} stop=${shadowTask.stopKind} devRounds=${devRounds.get("Shadow never changes")} notes=${shadowNotes.split("\n").length - 1}`,
);
const handoffRounds = byId(never.id).ledger.map((round) => round.hasHandoff);
check(
  "each round's context file carries the facts and the older rounds' ruled-out notes, and the ledger sees each hand-over",
  (roundsSeen.get("Never changes")?.[1] ?? "").includes("## Rounds, as Agent Fleet checked them") && (roundsSeen.get("Never changes")?.[1] ?? "").includes("writing \"fake\"") && handoffRounds.length > 0 && handoffRounds.every(Boolean),
  JSON.stringify(handoffRounds),
);

await orchestrator.startTasks([budget.id]);
await runUntilSettled([budget.id]);
const granted = byId(budget.id);
check(
  "T6b a person's Start after a budget stop grants 4 more rounds without resetting what was spent, and the task finishes",
  granted.stage === "done" && granted.spent.granted === 4 && granted.spent.rounds === 4 && granted.decisions.some((decision) => decision.by === "person" && decision.note.includes("4 more rounds")),
  `stage=${granted.stage} spent=${JSON.stringify(granted.spent)}`,
);
const first = await create("Contract first", "contract");
const second = await create("Contract second", "contract");
await orchestrator.startTasks([first.id]);
const firstRoundDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < firstRoundDeadline && byId(first.id).ledger.length === 0) {
  orchestrator.pumpTasks();
  await sleep(50);
}
await orchestrator.startTasks([second.id]);
let sawWait = false;
const collisionDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < collisionDeadline) {
  orchestrator.pumpTasks();
  const waiting = byId(second.id);
  if (waiting.dependsOn.includes(first.id)) sawWait = true;
  if ([first.id, second.id].map(byId).every(isSettled) && byId(second.id).stage !== "on-hold") break;
  await sleep(200);
}
const secondTask = byId(second.id);
check(
  "collision: the later of two tasks changing the same contract waits for the earlier one, then goes on",
  sawWait && secondTask.claims.some((claim) => claim.endsWith("api/openapi.yaml")) && byId(first.id).stage === "done" && ["done", "failed"].includes(secondTask.stage),
  `sawWait=${sawWait} first=${byId(first.id).stage} second=${secondTask.stage} note=${secondTask.readinessNote} claims=${JSON.stringify(secondTask.claims)}`,
);

const snapshotKeys = () => new Set(Object.values(repos).flatMap((repo) => git(repo, "for-each-ref", "--format=%(refname)", "refs/agent-fleet").split("\n")).map((ref) => ref.split("/")[2] ?? ""));
await orchestrator.runGuard();
const keptKeys = snapshotKeys();
check(
  "B9 the snapshots of a merged task are removed from the repository; those of a task whose pull request is still open stay",
  mergedLanding("Edits an existing test") !== undefined && !keptKeys.has(editsTest.id.slice(0, 8)) && keptKeys.has(codeBug.id.slice(0, 8)),
  `merged kept=${keptKeys.has(editsTest.id.slice(0, 8))} open kept=${keptKeys.has(codeBug.id.slice(0, 8))}`,
);
const reviewsBefore = codeReviews.get("Code review never reports") ?? 0;
await orchestrator.reopenTask(noCodeReport.id, "Vẫn sai khi giỏ rỗng");
const reopenDeadline = Date.now() + DEADLINE_MS;
while (Date.now() < reopenDeadline && !(byId(noCodeReport.id).stage === "done" || byId(noCodeReport.id).stage === "failed")) {
  orchestrator.pumpTasks();
  await sleep(100);
}
check(
  "B10 a reopened task has its new code reviewed again",
  (codeReviews.get("Code review never reports") ?? 0) > reviewsBefore,
  `stage=${byId(noCodeReport.id).stage} codeReviews=${reviewsBefore}→${codeReviews.get("Code review never reports")}`,
);

const answered = await create("Stops, then gets an answer", "lands");
const codeStopped = await create("Code review stops it", "lands");
await orchestrator.startTasks([answered.id, codeStopped.id]);
await runUntilSettled([answered.id, codeStopped.id]);
const stoppedFirst = byId(answered.id).stopKind;
const codeStoppedFirst = byId(codeStopped.id).stopKind;
const codeRoundsBefore = devRounds.get("Code review stops it") ?? 0;
const roundsBeforeAnswer = devRounds.get("Stops, then gets an answer") ?? 0;
await orchestrator.startTasks([answered.id, codeStopped.id]);
await runUntilSettled([answered.id, codeStopped.id]);
check(
  "R3 a task that stopped for a repeated problem goes on to a developer once it is started again, instead of stopping at the same review",
  stoppedFirst === "stalled" && roundsBeforeAnswer === 3 && (devRounds.get("Stops, then gets an answer") ?? 0) === 4 && byId(answered.id).stage !== "failed",
  `first=${stoppedFirst} devRounds=${roundsBeforeAnswer}→${devRounds.get("Stops, then gets an answer")} stage=${byId(answered.id).stage} stop=${byId(answered.id).stopKind} reason=${(byId(answered.id).failureReason ?? "").slice(0, 200)}`,
);

check(
  "R6 a task the code review stopped goes back to a developer once it is started again, instead of landing with the bug",
  codeStoppedFirst === "stalled" && codeRoundsBefore === 3 && devRounds.get("Code review stops it") === 4 && codeReviews.get("Code review stops it") === 5 && byId(codeStopped.id).stage !== "failed" && !byId(codeStopped.id).personTodos.some((todo) => todo.includes("review code còn lại")),
  `first=${codeStoppedFirst} devRounds=${codeRoundsBefore}→${devRounds.get("Code review stops it")} codeReviews=${codeReviews.get("Code review stops it")} stage=${byId(codeStopped.id).stage} todos=${JSON.stringify(byId(codeStopped.id).personTodos)}`,
);

const failed = results.filter((passed) => !passed).length;
log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
