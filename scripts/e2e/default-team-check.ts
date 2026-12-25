// What a new user gets on a machine with no data: the default team, its workflows and skills, and a
// first task that runs to its end. Real daemon processes in a temporary home, a stand-in for Claude,
// no model. Run: node scripts/e2e/default-team-check.ts [--packaged <win-unpacked folder>] [--shots <folder>]
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { AgentProfile, DaemonInfo, SkillsReport, SkillSummary, Task, Workflow } from "@agent-fleet/shared";
import { loadDaemonConfig } from "../../packages/daemon/src/config.ts";
import { DEFAULT_SKILL_NAMES, hashSkill, SKILL_MARKER_FILE, SKILL_STAGING_DIR } from "../../packages/daemon/src/skill-installer.ts";
import { buildAppWhenOutdated, withIsolatedApp } from "../lib/app-harness.mjs";
import { isDaemonListening, requestDaemon } from "../lib/daemon-client.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

interface Home {
  path: string;
  dataDir: string;
  skillsDir: string;
}

interface RecordedRun {
  role: string;
  risk: string;
  args: string[];
  skills: string | null;
}

const ROOT = resolve(import.meta.dirname, "..", "..");
const SOURCE_SKILLS_DIR = join(ROOT, "skills");
const SOURCE_DAEMON = join(ROOT, "packages", "daemon", "src", "main.ts");
const INSTALL_SCRIPT = join(ROOT, "scripts", "install.mjs");
const FAKE_AGENT = join(import.meta.dirname, "default-team-agent.mjs");
const EARLIER_RELEASE = "871eecb";
const OLDER_COPIES = [
  { name: "af-fleet-task", commit: "7032988" },
  { name: "af-setup", commit: "4bc8d76" },
];
const YOU_CHANGED_IT = "you changed it";
const CANNOT_TELL = "Agent Fleet cannot tell whether";
const APP_WINDOW = { width: 1280, height: 860 };
const PAINT_MS = 400;
const REPOSITORY_NAME = "sample-shop";
const RISKS = ["low", "medium", "high"] as const;
const WORKFLOW_ID_OF = { low: "quick", medium: "standard", high: "high-risk" };
const WORKFLOW_NAME_OF = { low: "Quick", medium: "Standard", high: "High risk" };
const FINISHED_STAGES = ["done", "failed", "rejected", "needs-input", "awaiting-approval"];
const TASK_TIMEOUT_MS = 120_000;
const EVERYONE = "*S-1-1-0";
const WORD_LIMITS = { "af-start-coding": 1300, "af-debugging": 900 };
const EXPECTED_AGENTS = [
  ["Supervisor", "supervise", "af-write-requirement"],
  ["Planner", "plan", "af-planning, af-review-adversarial-general"],
  ["Developer", "dev", "af-start-coding, af-debugging"],
  ["Reviewer", "review", "af-review-diff"],
  ["Deep reviewer", "review", "af-review-diff, af-review-edge-case-hunter, af-review-verification-gap"],
];
const EXPECTED_WORKFLOWS = [
  ["quick", "Quick", "Developer → Reviewer"],
  ["standard", "Standard", "Planner → Developer → Reviewer"],
  ["high-risk", "High risk", "Planner → Developer → Deep reviewer"],
];
const DENIED_COMMANDS = ["git add", "git commit", "git push", "git pull", "git reset", "git restore", "git checkout", "git switch", "git merge", "git rebase", "git cherry-pick", "git revert", "git tag", "git stash", "git clean", "git rm", "git mv", "git worktree", "gh"];
const DENIED_PATHS = ["Read(**/.env)", "Edit(**/.env)", "Edit(**/deploy/**)", "Edit(**/.github/**)"];
const WAITS_FOR_PERSON_PATTERN = /\bstop and (?:ask|wait|report)|\bwait for (?:an? )?(?:explicit|approval|go-ahead|person|people|the user|the owner|someone|confirmation|answer|reply)|\bask (?:the (?:user|owner|author)|someone|first|before)|\bdo not (?:continue|proceed) until/i;
const NOT_NEUTRAL_PATTERNS: readonly [string, RegExp][] = [
  ["a skill of another set", /`(?!af-)[a-z]{2}-[a-z][a-z-]+`/],
  ["the settings folder of another set", /\{project-root\}\/_\w+/],
  ["a user's own folder", /[A-Za-z]:[\\/]Users[\\/]\w|\/(?:home|Users)\/\w/],
  ["another repository", /github\.com\/(?!kaii193\/agent-fleet)[\w-]+\/[\w-]+/i],
];

const { values: options } = parseArgs({ options: { packaged: { type: "string" }, shots: { type: "string" } } });
const work = mkdtempSync(join(tmpdir(), "agent-fleet-default-team-"));
const shotsDir = resolve(options.shots ?? mkdtempSync(join(tmpdir(), "agent-fleet-default-team-shots-")));
const children = new Set<ChildProcess>();
const results: boolean[] = [];
let homeCount = 0;

function check(criterion: string, name: string, passed: boolean, detail: unknown = ""): void {
  results.push(passed);
  const text = typeof detail === "string" ? detail : JSON.stringify(detail);
  console.log(`${passed ? "PASS" : "FAIL"} [${criterion}] ${name}${text ? ` — ${text}` : ""}`);
}

const section = (title: string) => console.log(`\n== ${title}`);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function waitUntil<T>(what: string, produce: () => Promise<T> | T, timeoutMs = 20_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await produce();
    if (value) return value;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

function filesOf(directory: string): Record<string, string> {
  const paths = readdirSync(directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
  return Object.fromEntries(paths.map((entry) => join(entry.parentPath, entry.name)).sort().map((path) => [path.slice(directory.length + 1).replaceAll("\\", "/"), readFileSync(path, "latin1")]));
}

function createHome(name: string): Home {
  homeCount += 1;
  const path = join(work, `${homeCount}-${name}`);
  mkdirSync(path, { recursive: true });
  return { path, dataDir: join(path, "data"), skillsDir: join(path, ".claude", "skills") };
}

function environmentOf(home: Home, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("AGENT_FLEET_"));
  return {
    ...Object.fromEntries(inherited),
    USERPROFILE: home.path,
    HOME: home.path,
    APPDATA: join(home.path, "AppData", "Roaming"),
    LOCALAPPDATA: join(home.path, "AppData", "Local"),
    AGENT_FLEET_DATA_DIR: home.dataDir,
    AGENT_FLEET_SKILLS_DIR: home.skillsDir,
    AGENT_FLEET_CLAUDE: FAKE_AGENT,
    AGENT_FLEET_FAKE_AGENT_DIR: home.path,
    AGENT_FLEET_GH: "agent-fleet-no-such-gh",
    AGENT_FLEET_ISSUE_POLL_MINUTES: "0",
    AGENT_FLEET_SWEEP_MINUTES: "0",
    AGENT_FLEET_PR_REVIEW_MINUTES: "0",
    ...extra,
  };
}

async function withDaemon<T>(home: Home, use: (pipe: string) => Promise<T>, daemonEntry = SOURCE_DAEMON): Promise<T> {
  const pipe = `\\\\.\\pipe\\agent-fleet-default-team-${process.pid}-${homeCount}-${Date.now()}`;
  const daemon = spawn(process.execPath, [daemonEntry], { env: environmentOf(home, { AGENT_FLEET_PIPE: pipe }), stdio: "ignore" });
  children.add(daemon);
  daemon.once("exit", () => children.delete(daemon));
  await waitUntil("the daemon", () => isDaemonListening(pipe));
  try {
    return await use(pipe);
  } finally {
    await requestDaemon(pipe, "shutdown").catch(() => undefined);
    await waitUntil("the daemon to end", () => !children.has(daemon), 10_000).catch(() => daemon.kill());
  }
}

async function readTeam(pipe: string) {
  const agents = (await requestDaemon(pipe, "listAgents")) as AgentProfile[];
  const workflows = (await requestDaemon(pipe, "listWorkflows")) as Workflow[];
  const skills = (await requestDaemon(pipe, "listSkills")) as SkillSummary[];
  const { skills: report } = (await requestDaemon(pipe, "getDaemonInfo")) as DaemonInfo;
  return { agents, workflows, skills, report };
}

const stateOf = (report: SkillsReport | undefined, name: string) => report?.skills.find((skill) => skill.name === name);
const countStates = (report: SkillsReport | undefined) => Object.entries(Object.groupBy(report?.skills ?? [], (skill) => skill.state)).map(([state, skills]) => `${skills?.length} ${state}`).join(", ");

function describeSteps(workflow: Workflow, agents: readonly AgentProfile[]): string {
  return workflow.steps.map((step) => agents.find((agent) => agent.id === step.agentId)?.name ?? "?").join(" → ");
}

async function checkFreshTeam(criterion: string, home: Home, pipe: string): Promise<void> {
  const { agents, workflows, skills, report } = await readTeam(pipe);
  const agentRows = agents.map((agent) => [agent.name, agent.role, agent.skills.join(", ")]);
  for (const [name, role, agentSkills] of agentRows) console.log(`   agent ${name} (${role}): ${agentSkills}`);
  check(criterion, "the five default agents are there, with their skills", isDeepStrictEqual(agentRows, EXPECTED_AGENTS));
  const workflowRows = workflows.map((workflow) => [workflow.id, workflow.name, describeSteps(workflow, agents)]);
  for (const [id, name, steps] of workflowRows) console.log(`   workflow ${name} (${id}): ${steps}`);
  check(criterion, "the three default workflows are there, and no step waits for approval", isDeepStrictEqual(workflowRows, EXPECTED_WORKFLOWS) && workflows.every((workflow) => workflow.steps.every((step) => !step.waitForApproval)));
  const onDisk = readdirSync(home.skillsDir).sort();
  console.log(`   skills in <home>/.claude/skills: ${onDisk.join(", ")}`);
  check(criterion, "exactly the default skills are installed", isDeepStrictEqual(onDisk, [...DEFAULT_SKILL_NAMES].sort()) && countStates(report) === `${DEFAULT_SKILL_NAMES.length} installed`, countStates(report));
  const known = new Set(skills.map((skill) => skill.name));
  check(criterion, "every skill an agent names is one the daemon finds", agents.every((agent) => agent.skills.every((skill) => known.has(skill))));
}

function checkSkillsFolderRule(): void {
  const usual = loadDaemonConfig({});
  const onlyData = loadDaemonConfig({ AGENT_FLEET_DATA_DIR: join(work, "data") });
  check("1", "without settings of its own the daemon installs into ~/.claude/skills", usual.installsSkills && usual.skillsDir === join(homedir(), ".claude", "skills"));
  check("1", "a daemon with only its own data folder installs nothing", !onlyData.installsSkills);
}

function createRepository(home: Home): string {
  const path = join(home.path, REPOSITORY_NAME);
  writeFiles(path, {
    "check.mjs": `import { existsSync, readFileSync } from "node:fs";\nconst risk = process.argv[2];\nconst isThere = existsSync(risk + ".txt") && readFileSync(risk + ".txt", "utf8").trim() === risk;\nconsole.log((isThere ? "PASS " : "FAIL ") + risk + ".txt");\nprocess.exit(isThere ? 0 : 1);\n`,
  });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, env: environmentOf(home), stdio: ["ignore", "ignore", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "sample");
  git("config", "user.email", "sample@example.invalid");
  git("add", "-A");
  git("commit", "-q", "-m", "chore: start");
  return path;
}

function recordStages(pipe: string) {
  const stages = new Map<string, string[]>();
  const socket = connect(pipe);
  socket.on("error", () => undefined);
  createInterface({ input: socket }).on("line", (line) => {
    const { task } = JSON.parse(line) as { task?: Task };
    if (!task) return;
    const seen = stages.get(task.id) ?? [];
    if (seen.at(-1) !== task.stage) stages.set(task.id, [...seen, task.stage]);
  });
  return { stages, stop: () => socket.destroy() };
}

function createTask(pipe: string, projectId: string, risk: string): Promise<Task> {
  return requestDaemon(pipe, "createTask", {
    homeProjectId: projectId,
    title: `Risk ${risk}`,
    description: `Tóm tắt: Ghi lại mức rủi ro ${risk}.\n\nWrite ${risk}.txt.\n\nDone when:\n- ${risk}.txt says ${risk} — Proof: a script prints PASS`,
    goal: null,
    mode: { kind: "auto" },
    priority: "P2",
    risk: null,
    dependsOn: [],
    targetBranch: null,
  }) as Promise<Task>;
}

async function waitForEnd(pipe: string, taskId: string): Promise<Task> {
  return waitUntil(
    `task ${taskId} to end`,
    async () => ((await requestDaemon(pipe, "listTasks")) as Task[]).find((task) => task.id === taskId && FINISHED_STAGES.includes(task.stage)),
    TASK_TIMEOUT_MS,
  );
}

async function checkFirstTasks(home: Home, pipe: string): Promise<string> {
  const repoPath = createRepository(home);
  const project = (await requestDaemon(pipe, "addProject", { repoPath })) as { id: string };
  const recorder = recordStages(pipe);
  const { workflows } = await readTeam(pipe);
  for (const risk of RISKS) {
    const { id } = await createTask(pipe, project.id, risk);
    const task = await waitForEnd(pipe, id);
    const stages = recorder.stages.get(id) ?? [];
    const workflowId = workflows.find((workflow) => workflow.name === task.workflowName)?.id;
    const isRight = task.stage === "done" && task.risk === risk && workflowId === WORKFLOW_ID_OF[risk] && !stages.includes("awaiting-approval");
    check("3", `a ${risk} risk task runs workflow ${WORKFLOW_ID_OF[risk]} to its end`, isRight, `workflow ${workflowId} · ${stages.join(" → ")}${task.failureReason ? ` · ${task.failureReason}` : ""}`);
  }
  recorder.stop();
  const branch = await waitUntil("the work to reach a local branch", () => execFileSync("git", ["branch", "--list", "fleet/*", "--format=%(refname:short)"], { cwd: repoPath, encoding: "utf8" }).trim().split("\n")[0]);
  const isGathered = await waitUntil("all three files", () => RISKS.every((risk) => spawnSync("git", ["cat-file", "-e", `${branch}:${risk}.txt`], { cwd: repoPath }).status === 0)).catch(() => false);
  check("3", "the finished work is on a local branch of the repository", Boolean(isGathered), branch);
  return project.id;
}

function argumentAfter(args: readonly string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? "";
}

function checkDeveloperRights(home: Home): void {
  const runs = readFileSync(join(home.path, "runs.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as RecordedRun);
  const developer = runs.find((run) => run.role === "dev");
  if (!developer) return check("4", "the developer ran", false);
  const allowed = argumentAfter(developer.args, "--allowedTools");
  const denied = argumentAfter(developer.args, "--disallowedTools").split(",");
  const deniedPaths = (JSON.parse(argumentAfter(developer.args, "--settings")) as { permissions: { deny: string[] } }).permissions.deny;
  console.log(`   --allowedTools ${allowed}\n   --disallowedTools ${denied.join(",")}\n   --settings deny ${deniedPaths.join(", ")}`);
  check("4", "the default developer may run any command of the repository", allowed.split(",").includes("Bash"));
  check("4", "the git and gh commands Agent Fleet owns stay denied", isDeepStrictEqual(denied, DENIED_COMMANDS.map((command) => `Bash(${command}:*)`)), `${denied.length} commands`);
  check("4", ".env, deploy/ and .github/ stay closed", DENIED_PATHS.every((rule) => deniedPaths.includes(rule)));
  check("4", "its run names its skills", developer.skills === "af-start-coding, af-debugging", developer.skills ?? "none");
  const deepReviews = runs.filter((run) => run.role === "review" && run.risk === "high").length;
  check("4", "the agents without a command list may not run any command unasked", runs.filter((run) => run.role !== "dev").every((run) => !argumentAfter(run.args, "--allowedTools").split(",").includes("Bash")), `${runs.length} runs, ${deepReviews} of them high risk reviews`);
}

async function checkStoredInFile(home: Home, projectId: string): Promise<void> {
  const teamPath = join(home.path, "team", "team.json");
  await withDaemon(home, async (pipe) => void (await requestDaemon(pipe, "setTeamFile", { path: teamPath })));
  await withDaemon(home, async (pipe) => {
    const { workflows, agents } = await readTeam(pipe);
    const status = (await requestDaemon(pipe, "getTeamFile")) as { error: string | null };
    check("3", "after Store in a file and a restart the ids are the same", status.error === null && isDeepStrictEqual(workflows.map((workflow) => [workflow.id, workflow.name, describeSteps(workflow, agents)]), EXPECTED_WORKFLOWS), status.error ?? workflows.map((workflow) => workflow.id).join(", "));
    const { id } = await createTask(pipe, projectId, "high");
    const task = await waitUntil("the task to get its workflow", async () => ((await requestDaemon(pipe, "listTasks")) as Task[]).find((candidate) => candidate.id === id && (candidate.workflowName !== "" || candidate.stage === "needs-input")), TASK_TIMEOUT_MS);
    check("3", "and a high risk task still gets its workflow", task.workflowName === WORKFLOW_NAME_OF.high, task.workflowName || (task.failureReason ?? ""));
  });
}

const EARLIER_TEAM = {
  agents: [
    { id: "agent-planner", name: "Planner", role: "plan", model: null, skills: ["af-planning"], instructions: "", projectIds: [], commandAllowlist: [] },
    { id: "agent-developer", name: "Developer", role: "dev", model: "sonnet", skills: [], instructions: "Mine", projectIds: [], commandAllowlist: ["pnpm test"] },
    { id: "agent-reviewer", name: "Reviewer", role: "review", model: null, skills: ["af-review-diff"], instructions: "", projectIds: [], commandAllowlist: [] },
  ],
  workflows: [
    {
      id: "workflow-standard",
      name: "Plan, approve, develop, review",
      steps: [
        { role: "plan", agentId: "agent-planner", waitForApproval: true },
        { role: "dev", agentId: "agent-developer", waitForApproval: false },
        { role: "review", agentId: "agent-reviewer", waitForApproval: false },
      ],
    },
  ],
};

const TEAM_FILE = {
  version: 1,
  agents: [
    { id: "lead", name: "Lead", role: "supervise", skills: ["af-write-requirement"] },
    { id: "builder", name: "Builder", role: "dev", skills: ["af-start-coding"], allowedCommands: ["pnpm test"] },
  ],
  workflows: [{ id: "only", name: "Only this", steps: [{ role: "dev", agent: "builder", waitForApproval: true }] }],
};

async function checkExistingTeams(): Promise<void> {
  const saved = createHome("saved-team");
  writeFiles(saved.dataDir, { "state.json": JSON.stringify({ projects: [], runs: [], ...EARLIER_TEAM }) });
  await withDaemon(saved, async (pipe) => {
    const { agents, workflows } = await readTeam(pipe);
    check("5", "a team saved on this machine is unchanged", isDeepStrictEqual({ agents, workflows }, EARLIER_TEAM), `${agents.map((agent) => agent.name).join(", ")} · ${workflows.map((workflow) => workflow.name).join(", ")}`);
  });
  const stored = JSON.parse(readFileSync(join(saved.dataDir, "state.json"), "utf8")) as typeof EARLIER_TEAM;
  check("5", "and so is what is saved on disk", isDeepStrictEqual({ agents: stored.agents, workflows: stored.workflows }, EARLIER_TEAM));

  const filed = createHome("team-file");
  const teamPath = join(filed.path, "team.json");
  const before = `${JSON.stringify(TEAM_FILE, null, 4)}\n\n`;
  writeFiles(filed.path, { "team.json": before });
  const writtenAt = statSync(teamPath).mtimeMs;
  writeFiles(filed.dataDir, { "state.json": JSON.stringify({ projects: [], runs: [], ...EARLIER_TEAM, teamFile: teamPath }) });
  await withDaemon(filed, async (pipe) => {
    const { agents, workflows } = await readTeam(pipe);
    const status = (await requestDaemon(pipe, "getTeamFile")) as { error: string | null };
    check("5", "a team from team.json is loaded as written, its skills installed before it is read", status.error === null && agents.map((agent) => agent.id).join() === "lead,builder" && workflows.map((workflow) => workflow.id).join() === "only" && workflows[0]?.steps[0]?.waitForApproval === true, status.error ?? `${agents.map((agent) => agent.name).join(", ")} · ${workflows.map((workflow) => workflow.name).join(", ")}`);
  });
  check("5", "the bytes and the date of team.json did not change", readFileSync(teamPath, "utf8") === before && statSync(teamPath).mtimeMs === writtenAt, `${before.length} bytes`);
}

function writeEarlierRelease(name: string, target: string, commit = EARLIER_RELEASE): void {
  const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT });
  for (const path of git("ls-tree", "-r", "--name-only", commit, `skills/${name}/`).toString().trim().split("\n")) {
    const file = join(target, path.slice(`skills/${name}/`.length));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git("show", `${commit}:${path}`));
  }
}

async function writeMarkedSkill(directory: string, files: Record<string, string>): Promise<void> {
  writeFiles(directory, files);
  writeFiles(directory, { [SKILL_MARKER_FILE]: JSON.stringify({ hash: await hashSkill(directory) }) });
}

const sameAsBundle = async (home: Home, name: string) => (await hashSkill(join(home.skillsDir, name))) === (await hashSkill(join(SOURCE_SKILLS_DIR, name)));

async function checkSkillUpdates(): Promise<void> {
  const home = createHome("skills");
  const inHome = (name: string) => join(home.skillsDir, name);
  await writeMarkedSkill(inHome("af-planning"), { "SKILL.md": "an older version\n" });
  writeFiles(inHome("af-planning"), { "SKILL.md": "an older version, changed by me\n" });
  await writeMarkedSkill(inHome("af-review-diff"), { "SKILL.md": "an older version\n", "references/no-longer-there.md": "old\n" });
  await writeMarkedSkill(inHome("af-create-pr"), { "SKILL.md": "an older optional skill\n" });
  const changedSinceRelease: string[] = [];
  for (const name of readdirSync(SOURCE_SKILLS_DIR).filter((entry) => entry.startsWith("af-"))) {
    const probe = join(work, "earlier-release", name);
    const isInRelease = execFileSync("git", ["ls-tree", "--name-only", EARLIER_RELEASE, `skills/${name}`], { cwd: ROOT, encoding: "utf8" }).trim() !== "";
    if (!isInRelease) continue;
    writeEarlierRelease(name, probe);
    if ((await hashSkill(probe)) !== (await hashSkill(join(SOURCE_SKILLS_DIR, name)))) changedSinceRelease.push(name);
  }
  const unmarked = changedSinceRelease.filter((name) => name !== "af-planning");
  for (const name of unmarked) writeEarlierRelease(name, inHome(name));
  writeFiles(home.path, { "linked/SKILL.md": "kept somewhere else\n" });
  symlinkSync(join(home.path, "linked"), inHome("af-brainstorm"), "junction");
  writeFiles(home.skillsDir, { "my-own-skill/SKILL.md": "mine\n", "my-own-skill/notes/a.txt": "a\n", "a-file.txt": "b\n" });
  const others = () => ({ own: filesOf(inHome("my-own-skill")), file: readFileSync(inHome("a-file.txt"), "utf8"), linked: filesOf(join(home.path, "linked")) });
  const othersBefore = others();
  const editedBefore = filesOf(inHome("af-planning"));

  await withDaemon(home, async (pipe) => {
    const { report } = await readTeam(pipe);
    const edited = stateOf(report, "af-planning");
    check("6", "a skill its owner changed is not overwritten", isDeepStrictEqual(filesOf(inHome("af-planning")), editedBefore), `af-planning says "${editedBefore["SKILL.md"]?.trim()}"`);
    check("6", "and the daemon says it was changed and has a new version", edited?.state === "edited" && edited.hasNewVersion, edited);
    check("6", "a skill that is a link to another folder is left alone and reported", stateOf(report, "af-brainstorm")?.state === "edited" && isDeepStrictEqual(others().linked, othersBefore.linked), stateOf(report, "af-brainstorm"));
    check("7", "an older copy nobody changed is updated, without the file the new version dropped", stateOf(report, "af-review-diff")?.state === "updated" && (await sameAsBundle(home, "af-review-diff")) && !existsSync(join(inHome("af-review-diff"), "references")), "af-review-diff");
    const updated = unmarked.filter((name) => stateOf(report, name)?.state === "updated");
    check("7", "every copy made by the installer of the release before is updated too", unmarked.length > 0 && isDeepStrictEqual(updated, unmarked) && (await Promise.all(unmarked.map((name) => sameAsBundle(home, name)))).every(Boolean), updated.join(", "));
    check("7", "an optional skill that is already there is kept up to date, the others are not added", stateOf(report, "af-create-pr")?.state === "updated" && !existsSync(inHome("af-brd-format")), "af-create-pr");
    check("7", "other folders and files in the skills folder are unchanged", isDeepStrictEqual(others(), othersBefore), Object.keys(othersBefore.own).join(", "));
    check("7", "nothing temporary is left", !existsSync(inHome(SKILL_STAGING_DIR)));
  });
  const afterFirst = filesOf(home.skillsDir);
  await withDaemon(home, async (pipe) => {
    const { report } = await readTeam(pipe);
    check("7", "a second start changes nothing", isDeepStrictEqual(filesOf(home.skillsDir), afterFirst) && !report?.skills.some((skill) => skill.state === "updated" || skill.state === "installed"), countStates(report));
  });
}

async function putEditedAndUnknownCopies(skillsDir: string, editedName: string, unknownName: string): Promise<void> {
  await writeMarkedSkill(join(skillsDir, editedName), { "SKILL.md": "an older version\n" });
  writeFiles(join(skillsDir, editedName), { "SKILL.md": "changed by me\n" });
  writeFiles(join(skillsDir, unknownName), { "SKILL.md": "from an unknown place\n" });
}

async function checkCopiesWithoutMarker(): Promise<void> {
  const home = createHome("older-skills");
  for (const { name, commit } of OLDER_COPIES) writeEarlierRelease(name, join(home.skillsDir, name), commit);
  await putEditedAndUnknownCopies(home.skillsDir, "af-debugging", "af-planning");
  const keptFiles = () => ["af-debugging", "af-planning"].map((name) => filesOf(join(home.skillsDir, name)));
  const keptBefore = keptFiles();
  await withDaemon(home, async (pipe) => {
    const { report } = await readTeam(pipe);
    for (const { name, commit } of OLDER_COPIES) {
      check("7", `an unedited copy of ${name} from ${commit}, without a marker, is updated on start`, stateOf(report, name)?.state === "updated" && (await sameAsBundle(home, name)), stateOf(report, name));
    }
    const [edited, unknown] = [stateOf(report, "af-debugging"), stateOf(report, "af-planning")];
    check("6", "a copy without a marker that matches no version is reported as unknown origin", unknown?.isOriginUnknown === true && unknown.hasNewVersion, unknown);
    check("6", "a marked copy its owner changed is reported as edited, not as unknown", edited?.state === "edited" && edited.isOriginUnknown === undefined, edited);
    check("6", "the files of both are unchanged", isDeepStrictEqual(keptFiles(), keptBefore));
  });
}

async function checkBlockedFolder(): Promise<void> {
  const blocked = createHome("blocked-by-a-file");
  writeFiles(join(blocked.path, ".claude"), { skills: "a file where the folder should be" });
  await withDaemon(blocked, async (pipe) => {
    const { agents, report } = await readTeam(pipe);
    check("8", "with a file where the skills folder should be, the daemon answers and says why", agents.length === EXPECTED_AGENTS.length && Boolean(report?.error), report?.error ?? "");
  });
  check("8", "and the reason is in its log", readFileSync(join(blocked.dataDir, "daemon.log"), "utf8").includes("Installing the default skills"));

  const readOnly = createHome("no-write-permission");
  mkdirSync(readOnly.skillsDir, { recursive: true });
  execFileSync("icacls", [readOnly.skillsDir, "/deny", `${EVERYONE}:(WD,AD)`], { stdio: "ignore" });
  try {
    await withDaemon(readOnly, async (pipe) => {
      const { agents, report } = await readTeam(pipe);
      const failed = report?.skills.filter((skill) => skill.state === "failed") ?? [];
      check("8", "without permission to write, the daemon answers and gives a reason per skill", agents.length === EXPECTED_AGENTS.length && failed.length === DEFAULT_SKILL_NAMES.length && failed.every((skill) => Boolean(skill.detail)), `${failed.length} failed; ${failed[0]?.name}: ${failed[0]?.detail}`);
    });
  } finally {
    execFileSync("icacls", [readOnly.skillsDir, "/remove:d", EVERYONE], { stdio: "ignore" });
  }
}

function runInstallScript(home: Home, ...args: string[]): string {
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const PATH = [dirname(process.execPath), join(systemRoot, "System32"), systemRoot].join(delimiter);
  const inherited = Object.fromEntries(Object.entries(environmentOf(home)).filter(([name]) => name.toUpperCase() !== "PATH"));
  const result = spawnSync(process.execPath, [INSTALL_SCRIPT, ...args], { env: { ...inherited, PATH }, encoding: "utf8" });
  return `${result.stdout}${result.stderr}`;
}

async function checkInstallScript(): Promise<void> {
  const home = createHome("install-script");
  await writeMarkedSkill(join(home.skillsDir, "af-debugging"), { "SKILL.md": "an older version\n" });
  writeFiles(join(home.skillsDir, "af-debugging"), { "SKILL.md": "changed by me\n" });
  await writeMarkedSkill(join(home.skillsDir, "af-review-diff"), { "SKILL.md": "an older version\n" });
  const before = filesOf(home.path);
  const rehearsal = runInstallScript(home, "--dry-run");
  console.log(rehearsal.split("\n").filter((line) => /af-debugging|af-review-diff|af-create-pr/.test(line)).map((line) => `   ${line.trim()}`).join("\n"));
  check("9", "install.mjs --dry-run writes nothing and says what it would do", isDeepStrictEqual(filesOf(home.path), before) && rehearsal.includes("[dry-run] would update af-review-diff"), `${Object.keys(before).length} files before and after`);
  const output = runInstallScript(home);
  console.log(output.split("\n").filter((line) => /af-debugging|af-review-diff|af-create-pr/.test(line)).map((line) => `   ${line.trim()}`).join("\n"));
  check("9", "install.mjs keeps the changed skill and says how to take the new one", readFileSync(join(home.skillsDir, "af-debugging", "SKILL.md"), "utf8") === "changed by me\n" && /kept af-debugging: you changed it\. A new version is available: delete /.test(output));
  const everySkill = readdirSync(SOURCE_SKILLS_DIR).filter((name) => name.startsWith("af-"));
  const missing = everySkill.filter((name) => !existsSync(join(home.skillsDir, name, "SKILL.md")));
  check("9", "it installs every other skill, the optional ones too", missing.length === 0 && (await sameAsBundle(home, "af-review-diff")), `${everySkill.length} skills`);

  const mixed = createHome("install-script-unknown");
  await putEditedAndUnknownCopies(mixed.skillsDir, "af-debugging", "af-planning");
  const keptLines = runInstallScript(mixed).split("\n").filter((line) => line.includes("   kept "));
  const [editedLine = "", unknownLine = ""] = ["af-debugging", "af-planning"].map((name) => keptLines.find((line) => line.includes(`kept ${name}:`)) ?? "");
  console.log(`   edited copy:  ${editedLine.trim()}\n   unknown copy: ${unknownLine.trim()}`);
  check("9", "install.mjs says it cannot tell whether an unknown copy was changed, and that it kept it", unknownLine.includes(CANNOT_TELL) && unknownLine.includes("kept the existing copy") && !unknownLine.includes(YOU_CHANGED_IT));
  check("9", "install.mjs says you changed it only for the copy whose marker proves it", editedLine.includes(YOU_CHANGED_IT) && !editedLine.includes(CANNOT_TELL) && keptLines.length === 2);
  check("9", "install.mjs leaves the unknown copy as it was", isDeepStrictEqual(filesOf(join(mixed.skillsDir, "af-planning")), { "SKILL.md": "from an unknown place\n" }));

  const readOnly = createHome("install-script-no-permission");
  mkdirSync(readOnly.skillsDir, { recursive: true });
  execFileSync("icacls", [readOnly.skillsDir, "/deny", `${EVERYONE}:(WD,AD)`], { stdio: "ignore" });
  try {
    const refusals = runInstallScript(readOnly).split("\n").filter((line) => line.includes("EPERM"));
    check("9", "without permission to write, install.mjs tells the shared reason once and names every skill", refusals.length === 1 && everySkill.every((name) => refusals[0]?.includes(name)), refusals[0]);
  } finally {
    execFileSync("icacls", [readOnly.skillsDir, "/remove:d", EVERYONE], { stdio: "ignore" });
  }
}

async function checkAppNotice(): Promise<void> {
  const home = createHome("app-notice");
  await putEditedAndUnknownCopies(home.skillsDir, "af-debugging", "af-planning");
  await buildAppWhenOutdated();
  const environment = { AGENT_FLEET_SKILLS_DIR: home.skillsDir };
  await withIsolatedApp({ name: "default-team-notice", projects: [], createState: () => ({ runs: [] }), shotsDir, viewport: APP_WINDOW, environment }, async ({ page }) => {
    await page.click("tab-agents");
    await waitUntil("the skill notice", () => page.exists("skill-updates"));
    await sleep(PAINT_MS);
    const sentences = (await page.evaluate(`[...document.querySelectorAll('[data-testid="skill-updates"] .skills-notice > span')].map((sentence) => sentence.textContent)`)) as string[];
    const [editedText = "", unknownText = ""] = ["af-debugging", "af-planning"].map((name) => sentences.find((sentence) => sentence.includes(name)) ?? "");
    console.log(`   edited copy:  ${editedText}\n   unknown copy: ${unknownText}`);
    check("9", "the app says it cannot tell whether an unknown copy was changed, and that it kept it", unknownText.startsWith(`${CANNOT_TELL} af-planning was changed, so it kept the existing copy.`) && !unknownText.includes("You changed"));
    check("9", "the app says you changed it only for the copy whose marker proves it", editedText.startsWith("You changed af-debugging,") && !editedText.includes(CANNOT_TELL) && sentences.length === 2);
    const teamFileButton = await page.evaluate(`document.querySelector('[data-testid="team-file-bar"] button')?.textContent.trim() ?? null`);
    check("9", "the Agents tab has the button Store in a file that af-setup names", teamFileButton === "Store in a file", teamFileButton);
    await page.shoot("agents-tab-skill-notice");
    console.log(`   screenshot: ${join(shotsDir, "agents-tab-skill-notice.png")}`);
  });
}

const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean).length;
const readSkill = (name: string) => Object.entries(filesOf(join(SOURCE_SKILLS_DIR, name))).map(([path, content]) => ({ path: `${name}/${path}`, text: Buffer.from(content, "latin1").toString("utf8") }));

function linesMatching(name: string, pattern: RegExp): string[] {
  return readSkill(name).flatMap(({ path, text }) => text.split("\n").flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1} ${pattern.exec(line)?.[0]}`] : [])));
}

function privateNamePattern(): RegExp | null {
  const names = (process.env.AGENT_FLEET_PRIVATE_NAMES ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  if (names.length === 0) return null;
  return new RegExp(names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "i");
}

function checkSkillTexts(): void {
  const privateNames = privateNamePattern();
  const patterns = [...NOT_NEUTRAL_PATTERNS, ...(privateNames ? ([["a private name", privateNames]] as [string, RegExp][]) : [])];
  for (const [name, limit] of Object.entries(WORD_LIMITS)) {
    const words = readSkill(name).reduce((sum, { text }) => sum + wordsIn(text), 0);
    check("11", `${name} has at most ${limit} words`, words <= limit, `${words} words`);
    const waits = linesMatching(name, WAITS_FOR_PERSON_PATTERN);
    check("11", `${name} never tells the agent to stop for a person`, waits.length === 0, waits.join("; "));
  }
  for (const name of DEFAULT_SKILL_NAMES) {
    const found = patterns.flatMap(([what, pattern]) => linesMatching(name, pattern).map((line) => `${what}: ${line}`));
    check("11", `${name} names no private project`, found.length === 0, found.join("; "));
  }
  console.log(`   private names given at run time: ${privateNames ? "yes" : "none (set AGENT_FLEET_PRIVATE_NAMES=name,name to check them)"}`);
}

function namesInTable(readme: string, heading: string): string[] {
  const body = readme.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
  return [...body.matchAll(/^\| `(af-[\w-]+)` \|/gm)].map((match) => match[1] ?? "");
}

function checkSkillsReadme(): void {
  const readme = readFileSync(join(SOURCE_SKILLS_DIR, "README.md"), "utf8").replaceAll("\r\n", "\n");
  const [defaults, optional] = [namesInTable(readme, "Mặc định"), namesInTable(readme, "Tuỳ chọn")];
  const folders = readdirSync(SOURCE_SKILLS_DIR).filter((name) => name.startsWith("af-")).sort();
  console.log(`   Mặc định (${defaults.length}): ${defaults.join(", ")}\n   Tuỳ chọn (${optional.length}): ${optional.join(", ")}`);
  check("12", "the table Mặc định lists the skills the app installs", isDeepStrictEqual([...defaults].sort(), [...DEFAULT_SKILL_NAMES].sort()));
  check("12", "the two tables together list every skill folder once", isDeepStrictEqual([...defaults, ...optional].sort(), folders), `${folders.length} folders`);
  check("12", "the source of ideas of af-debugging is named", /af-debugging[^\n]*systematic-debugging[^\n]*github\.com\/obra\/superpowers[^\n]*MIT/.test(readme));
}

async function checkPackaged(directory: string): Promise<void> {
  const resources = join(resolve(directory), "resources");
  const packed = existsSync(join(resources, "skills")) ? readdirSync(join(resources, "skills")).sort() : [];
  console.log(`   ${join(resources, "skills")}: ${packed.join(", ")}`);
  const folders = readdirSync(SOURCE_SKILLS_DIR).filter((name) => name.startsWith("af-")).sort();
  const areEqual = (await Promise.all(packed.map(async (name) => (await hashSkill(join(resources, "skills", name))) === (await hashSkill(join(SOURCE_SKILLS_DIR, name)))))).every(Boolean);
  check("10", "the package holds every skill, equal to its source", isDeepStrictEqual(packed, folders) && areEqual, `${packed.length} skills`);
  const home = createHome("packaged");
  await withDaemon(home, (pipe) => checkFreshTeam("10", home, pipe), join(resources, "services", "daemon.mjs"));
}

async function hashRealSkills(): Promise<string> {
  const directory = join(homedir(), ".claude", "skills");
  if (!existsSync(directory)) return "no folder";
  const skills = readdirSync(directory, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name.startsWith("af-"));
  const hashes = skills.map(async (entry) => `${entry.name} ${existsSync(join(directory, entry.name, SKILL_MARKER_FILE))} ${await hashSkill(join(directory, entry.name))}`);
  return (await Promise.all(hashes)).join("\n");
}

const realSkillsBefore = await hashRealSkills();
try {
  section("A machine with no data");
  checkSkillsFolderRule();
  const fresh = createHome("fresh");
  const projectId = await withDaemon(fresh, async (pipe) => {
    await checkFreshTeam("1", fresh, pipe);
    section("The first tasks, on a repository nobody configured");
    return checkFirstTasks(fresh, pipe);
  });
  section("What the developer may run");
  checkDeveloperRights(fresh);
  section("The default team stored in a file");
  await checkStoredInFile(fresh, projectId);
  section("Teams that were already there");
  await checkExistingTeams();
  section("Skills that were already there");
  await checkSkillUpdates();
  await checkCopiesWithoutMarker();
  section("A skills folder that cannot be written");
  await checkBlockedFolder();
  section("scripts/install.mjs");
  await checkInstallScript();
  section("The notice in the app");
  await checkAppNotice();
  section("The text of the skills");
  checkSkillTexts();
  checkSkillsReadme();
  section("The packaged app");
  if (options.packaged) await checkPackaged(options.packaged);
  else console.log("NOT RUN [10] the packaged app: build it, then add --packaged <win-unpacked folder>");
  section("This machine");
  check("safety", "the real ~/.claude/skills was not touched", (await hashRealSkills()) === realSkillsBefore);
} finally {
  for (const child of children) child.kill();
  await sleep(300);
  await deleteTemporaryFolder(work);
}
const failed = results.filter((passed) => !passed).length;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${results.length - failed} of ${results.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
