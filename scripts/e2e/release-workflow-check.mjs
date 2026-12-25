import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, matchesGlob, posix, resolve } from "node:path";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const ACTIVE_DIR = ".github/workflows";
const TEMPLATE_DIR = "templates/github/agent-fleet-repository";
const WORKFLOW_NAMES = ["check.yml", "release.yml"];
const DIST = "packages/app/dist";
const PACKAGE_PATH = "packages/app/package.json";
const OFFICIAL_PINNED_ACTION = /^actions\/[\w-]+@[0-9a-f]{40}$/;
const TOKEN_REFERENCE = /secrets\.|secrets\[|github\.token|GITHUB_TOKEN|GH_TOKEN/;
const NODE_WARNING = /^\(node:\d+\)|^\(Use `node /;
const SHELL_TITLES = [
  'fix: keep $(touch pwned) and `touch pwned` & echo x > pwned | "%PATH%" as text',
  "fix: tiếng Việt '; touch pwned; # ${{ github.token }} $env:PATH <b>&amp; !PATH!",
  "fix: a & echo x > pwned & rem",
  "fix: b; echo x > pwned; #",
];
const GIT_IDENTITY = ["-c", "user.name=Release check", "-c", "user.email=release-check@example.invalid", "-c", "core.autocrlf=false"];
const FAKE_PNPM = `
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const step = process.argv[2];
appendFileSync(process.env.FAKE_PNPM_LOG, step + "\\n");
if (process.env.FAKE_PNPM_FAIL === step) {
  console.error("fake pnpm: " + step + " failed");
  process.exit(1);
}
if (step === "dist") {
  const { version, build } = JSON.parse(readFileSync("${PACKAGE_PATH}", "utf8"));
  mkdirSync("${DIST}", { recursive: true });
  writeFileSync("${DIST}/" + build.nsis.artifactName.replace("\${version}", version), "installer " + version);
  const tagDuringDist = process.env.FAKE_PNPM_TAG_DURING_DIST;
  if (tagDuringDist) execFileSync("git", ["--git-dir", process.env.FAKE_GH_ORIGIN, "update-ref", "refs/tags/" + tagDuringDist, "refs/heads/master"]);
}
`;

const results = [];
function check(name, passed, detail = "") {
  results.push(Boolean(passed));
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const isAppImport = specifier.startsWith(".") && !/\.\w+$/.test(specifier) && context.parentURL?.includes("/packages/app/src/");
    return nextResolve(isAppImport ? `${specifier}.ts` : specifier, context);
  },
});
const { installerNameOf } = await import("../../packages/app/src/main/update/update-source.ts");
const { pickNewestRelease } = await import("../../packages/app/src/main/update/releases.ts");

function loadYamlParser() {
  const requireFrom = (parent, name) => createRequire(parent.resolve(`${name}/package.json`));
  const app = createRequire(join(ROOT, PACKAGE_PATH));
  return requireFrom(requireFrom(app, "electron-builder"), "app-builder-lib")("js-yaml");
}

function readWorkflows() {
  const yaml = loadYamlParser();
  const readFrom = (directory, name) => (existsSync(join(ROOT, directory, name)) ? readFileSync(join(ROOT, directory, name), "utf8").replaceAll("\r\n", "\n") : null);
  return WORKFLOW_NAMES.map((name) => {
    const active = readFrom(ACTIVE_DIR, name);
    const template = readFrom(TEMPLATE_DIR, name);
    const text = active ?? template;
    console.log(`${name}: read from ${active === null ? `${TEMPLATE_DIR}/ (not moved to ${ACTIVE_DIR}/ yet, so GitHub does not run it)` : `${ACTIVE_DIR}/`}`);
    check(`0 ${name} is there, without a second copy that differs`, text !== null && (active === null || template === null || active === template));
    if (text === null) throw new Error(`${name} is in neither ${ACTIVE_DIR}/ nor ${TEMPLATE_DIR}/`);
    return { name, text, content: yaml.load(text) };
  });
}

const stepsOf = (workflow) => Object.values(workflow.content.jobs).flatMap((job) => job.steps);
const commandsOf = (job) => job.steps.flatMap((step) => (step.run ? [step.run.trim()] : []));
const effectivePermissions = (workflow, job) => job.permissions ?? workflow.content.permissions;
const isReadOnly = (permissions) => JSON.stringify(permissions) === '{"contents":"read"}';

function checkPullRequestWorkflow(workflow) {
  const { content, text } = workflow;
  const jobs = Object.values(content.jobs);
  const commands = jobs.flatMap(commandsOf);
  check("1 every pull request into master starts it, and nothing else", JSON.stringify(content.on) === '{"pull_request":{"branches":["master"]}}', JSON.stringify(content.on));
  check("1 it runs on Windows", jobs.every((job) => job["runs-on"].startsWith("windows-")), jobs.map((job) => job["runs-on"]).join(", "));
  check("1 it runs typecheck, lint and test", ["pnpm typecheck", "pnpm lint", "pnpm test"].every((command) => commands.includes(command)), commands.join(" · "));
  check("1 no job or step may be skipped or fail unnoticed", [...jobs, ...stepsOf(workflow)].every((part) => part.if === undefined && !part["continue-on-error"]));
  check("1 it may only read", jobs.every((job) => isReadOnly(effectivePermissions(workflow, job))), JSON.stringify(content.permissions));
  check("1 it uses no secret or token", !TOKEN_REFERENCE.test(text));
}

function checkReleaseTriggers({ content }) {
  const { push, ...otherTriggers } = content.on;
  const releases = (files) => files.some((file) => push.paths.some((pattern) => posix.matchesGlob(file, pattern)));
  const releasing = [["packages/daemon/src/main.ts"], [PACKAGE_PATH], ["scripts/agent-tools/remove-file.mjs"], ["pnpm-lock.yaml"], ["README.md", "packages/shared/src/index.ts"]];
  const quiet = [["README.md"], ["docs/worklogs/2026-12-25-release-workflow.md", "README.md"], ["docs/images/task-lifecycle.svg"]];
  for (const files of releasing) check(`2 a merge that changes ${files.join(" and ")} releases`, releases(files));
  for (const files of quiet) check(`2 a merge that changes ${files.join(" and ")} does not release`, !releases(files));
  check("2 only pushes to master and a person start it", JSON.stringify(push.branches) === '["master"]' && Object.keys(otherTriggers).join() === "workflow_dispatch", Object.keys(content.on).join(", "));
  check("2 it has a Run workflow button without questions", "workflow_dispatch" in content.on && !content.on.workflow_dispatch?.inputs);
}

function checkReleaseJobs(workflow) {
  const { content } = workflow;
  const { build, publish } = content.jobs;
  check("2 a run by hand works on master only", build.if === "github.ref == 'refs/heads/master'", build.if);
  check("3 runs never overlap, and a running release is not cut off", content.concurrency.group === "release" && content.concurrency["cancel-in-progress"] === false, JSON.stringify(content.concurrency));
  check("5 publish waits for a build that passed", publish.needs === "build" && publish.if === "needs.build.outputs.should-publish == 'true'", publish.if);
  check("5 build checks and packages through the release script", commandsOf(build).includes("node scripts/release.mjs --stage build"), commandsOf(build).join(" · "));
  check("5 no step may fail unnoticed", [build, publish, ...stepsOf(workflow)].every((part) => !part["continue-on-error"]));
  check("8 publish runs only the release script and installs no package", commandsOf(publish).join() === "node scripts/release.mjs --stage publish", commandsOf(publish).join(" · "));
}

function checkRights(workflows) {
  const jobs = workflows.flatMap((workflow) => Object.entries(workflow.content.jobs).map(([name, job]) => ({ name: `${workflow.name} ${name}`, permissions: effectivePermissions(workflow, job) })));
  for (const { name, permissions } of jobs) console.log(`     ${name}: ${JSON.stringify(permissions)}`);
  const writers = jobs.filter(({ permissions }) => !isReadOnly(permissions));
  check("8 only publish may write, and only contents", writers.length === 1 && writers[0].name === "release.yml publish" && JSON.stringify(writers[0].permissions) === '{"contents":"write"}', writers.map(({ name }) => name).join());

  const steps = workflows.flatMap(stepsOf);
  const tokenSteps = steps.filter((step) => TOKEN_REFERENCE.test(JSON.stringify(step)));
  const tokenMentions = workflows.flatMap(({ text }) => text.split("\n").filter((line) => TOKEN_REFERENCE.test(line)));
  const isOnlyOnPublish = tokenSteps.length === 1 && tokenSteps[0].run === "node scripts/release.mjs --stage publish" && tokenSteps[0].env.GH_TOKEN === "${{ github.token }}";
  check("8 GITHUB_TOKEN is the only token, on the publish step only", isOnlyOnPublish && tokenMentions.length === 1, tokenSteps.map((step) => step.name).join());
  for (const action of new Set(steps.flatMap((step) => step.uses ?? []))) check(`8 ${action}: official and pinned to a commit`, OFFICIAL_PINNED_ACTION.test(action));
  check("8 no checkout leaves the token in git's settings", steps.filter((step) => step.uses?.startsWith("actions/checkout@")).every((step) => step.with["persist-credentials"] === false));
  check("7 no command holds a ${{ }} value", steps.every((step) => !step.run?.includes("${{")));
}

function environmentWith(programsDir, additions) {
  const inherited = Object.entries(process.env).filter(([name]) => !/^(path|gh_token|github_token|github_output)$/i.test(name));
  return { ...Object.fromEntries(inherited), PATH: `${programsDir}${delimiter}${process.env.PATH}`, ...additions };
}

function createSandbox(work, workflow) {
  const origin = join(work, "origin.git");
  const developer = join(work, "developer");
  const programs = join(work, "programs");
  const pnpmLog = join(work, "pnpm.log");
  const ghState = join(work, "releases.json");
  let runNumber = 0;

  const gitIn = (directory, ...args) => execFileSync("git", [...GIT_IDENTITY, ...args], { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const git = (...args) => gitIn(developer, ...args);
  const master = () => gitIn(origin, "rev-parse", "refs/heads/master");
  const readReleases = () => JSON.parse(readFileSync(ghState, "utf8"));
  const saveReleases = (releases) => writeFileSync(ghState, JSON.stringify(releases));
  const publicTags = () => readReleases().filter((release) => !release.draft).map((release) => release.tag_name);
  const drafts = () => readReleases().filter((release) => release.draft);
  const addDraft = (tag, author) => saveReleases([{ id: 900 + readReleases().length, tag_name: tag, draft: true, prerelease: false, body: "", author: { login: author }, assets: [] }, ...readReleases()]);
  const tagInOrigin = (tag, commit) => gitIn(origin, "update-ref", `refs/tags/${tag}`, commit);
  const push = () => git("push", "--quiet", "origin", "master");
  const commit = (title, version) => {
    if (version) {
      const path = join(developer, PACKAGE_PATH);
      writeFileSync(path, readFileSync(path, "utf8").replace(/"version": "[^"]+"/, `"version": "${version}"`));
    }
    writeFileSync(join(work, "title.txt"), title);
    git("commit", "--quiet", "--all", "--allow-empty", "--cleanup=verbatim", "--file", join(work, "title.txt"));
  };
  const merge = (title, version) => {
    commit(title, version);
    push();
    return master();
  };

  const environment = (additions) => environmentWith(programs, { AGENT_FLEET_GH: join(ROOT, "scripts", "e2e", "fake-release-gh.mjs"), FAKE_GH_STATE: ghState, FAKE_GH_ORIGIN: origin, FAKE_PNPM_LOG: pnpmLog, ...additions });
  const runScript = (directory, args, additions) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: directory, encoding: "utf8", env: environment(additions) });
    return { isGreen: status === 0, output: `${stdout}${stderr}` };
  };
  const runReleaseCommand = (job, directory, additions) => {
    const [command] = commandsOf(job).filter((candidate) => candidate.startsWith("node "));
    return runScript(directory, command.split(" ").slice(1), additions);
  };
  const checkOutForBuild = (directory, commitId) => {
    execFileSync("git", [...GIT_IDENTITY, "clone", "--quiet", "--no-checkout", origin, directory], { stdio: "ignore" });
    gitIn(directory, "config", "core.autocrlf", "false");
    gitIn(directory, "checkout", "--quiet", "--detach", commitId);
  };
  const checkOutForPublish = (directory, commitId) => {
    mkdirSync(directory, { recursive: true });
    gitIn(directory, "init", "--quiet");
    gitIn(directory, "config", "core.autocrlf", "false");
    gitIn(directory, "remote", "add", "origin", origin);
    gitIn(directory, "fetch", "--quiet", "--depth=1", `file://${origin.replaceAll("\\", "/")}`, commitId);
    gitIn(directory, "checkout", "--quiet", "--detach", "FETCH_HEAD");
  };
  const passArtifact = (from, to) => {
    const { with: upload } = workflow.content.jobs.build.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@"));
    const patterns = upload.path.trim().split("\n");
    mkdirSync(join(to, DIST), { recursive: true });
    for (const name of readdirSync(join(from, DIST))) {
      if (patterns.some((pattern) => matchesGlob(`${DIST}/${name}`, pattern))) copyFileSync(join(from, DIST, name), join(to, DIST, name));
    }
  };

  const runWorkflow = async ({ commitId = master(), pnpmFault = "", ghFault = "", betweenJobs = () => undefined } = {}) => {
    runNumber += 1;
    const buildDir = join(work, `run-${runNumber}-build`);
    const publishDir = join(work, `run-${runNumber}-publish`);
    const githubOutput = join(work, `run-${runNumber}-output.txt`);
    const before = { publicTags: publicTags(), master: master() };
    writeFileSync(pnpmLog, "");
    writeFileSync(githubOutput, "");
    checkOutForBuild(buildDir, commitId);
    const build = runReleaseCommand(workflow.content.jobs.build, buildDir, { GITHUB_OUTPUT: githubOutput, FAKE_PNPM_FAIL: pnpmFault, AGENT_FLEET_GH: "no-gh-in-the-build-job" });
    const changedFiles = gitIn(buildDir, "status", "--porcelain");
    const shouldPublish = build.isGreen && readFileSync(githubOutput, "utf8") === "should-publish=true\n";
    let publish = null;
    if (shouldPublish) {
      checkOutForPublish(publishDir, commitId);
      passArtifact(buildDir, publishDir);
      betweenJobs(publishDir);
      publish = runReleaseCommand(workflow.content.jobs.publish, publishDir, { FAKE_GH_FAULT: ghFault });
    }
    const pwnedFiles = [buildDir, publishDir].flatMap((directory) => (existsSync(directory) ? readdirSync(directory, { recursive: true }).filter((path) => basename(path) === "pwned") : []));
    const run = {
      isGreen: build.isGreen && (publish?.isGreen ?? true),
      didPublishStart: publish !== null,
      output: `${build.output}${publish?.output ?? ""}`,
      pnpmSteps: readFileSync(pnpmLog, "utf8").trim().split("\n").filter(Boolean),
      changedFiles,
      pwnedFiles,
      before,
      after: { publicTags: publicTags(), master: master() },
    };
    for (const directory of [buildDir, publishDir]) await deleteTemporaryFolder(directory);
    return run;
  };

  mkdirSync(programs, { recursive: true });
  writeFileSync(join(programs, "fake-pnpm.mjs"), FAKE_PNPM);
  writeFileSync(join(programs, "pnpm.cmd"), `@"${process.execPath}" "%~dp0fake-pnpm.mjs" %*\r\n`);
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((file) => file && existsSync(join(ROOT, file)));
  for (const file of files) {
    mkdirSync(dirname(join(developer, file)), { recursive: true });
    copyFileSync(join(ROOT, file), join(developer, file));
  }
  execFileSync("git", ["init", "--quiet", "--bare", "--initial-branch=master", origin], { stdio: "ignore" });
  gitIn(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  git("init", "--quiet", "--initial-branch=master");
  git("config", "core.autocrlf", "false");
  git("add", "-A");
  git("remote", "add", "origin", origin);
  const firstCommit = merge("chore: the last release", "0.1.71");
  tagInOrigin("v0.1.71", firstCommit);
  saveReleases([{ id: 1, tag_name: "v0.1.71", draft: false, prerelease: false, body: "", author: { login: "kaii193" }, assets: [] }]);

  return { developer, git, merge, commit, push, master, readReleases, saveReleases, addDraft, publicTags, drafts, tagInOrigin, runWorkflow, runScript };
}

const listOf = (tags) => tags.join(", ") || "none";
const lastLines = (output) => output.trim().split("\n").filter((line) => line.trim() && !line.startsWith(">") && !NODE_WARNING.test(line)).slice(-3).join(" / ");
const summaryOf = (run) => `run ${run.isGreen ? "ended green" : "failed"}; public before: ${listOf(run.before.publicTags)}; after: ${listOf(run.after.publicTags)}; ${lastLines(run.output)}`;
const isPublicListUnchanged = (run) => listOf(run.before.publicTags) === listOf(run.after.publicTags);

async function expectRelease(sandbox, name, version, options) {
  const run = await sandbox.runWorkflow(options);
  const release = sandbox.readReleases().find((candidate) => candidate.tag_name === `v${version}` && !candidate.draft);
  const isNew = !run.before.publicTags.includes(`v${version}`);
  check(`3 ${name}: ${version}`, run.isGreen && release && isNew, release ? `public: ${listOf(run.after.publicTags)}` : summaryOf(run));
  if (!release) return null;
  check(`4 ${name}: master has no new commit`, run.before.master === run.after.master, `${run.before.master} before, ${run.after.master} after`);
  const offered = pickNewestRelease(sandbox.readReleases(), "0.1.71");
  const hasInstaller = offered?.assets.some((asset) => asset.name === installerNameOf(offered.version));
  check(`6 ${name}: the app offers it and finds its installer`, offered?.version === version && hasInstaller, offered?.assets.map((asset) => asset.name).join());
  check(`3 ${name}: the tag is on the merged commit, and no file stays changed`, release.target_commitish === run.after.master && run.changedFiles === "", `${release.target_commitish.slice(0, 7)}, changed: ${run.changedFiles || "none"}`);
  return { ...run, release };
}

async function expectSkip(sandbox, name, options) {
  const run = await sandbox.runWorkflow(options);
  check(`3 ${name}: ends green, no release`, run.isGreen && !run.didPublishStart && run.pnpmSteps.length === 0 && isPublicListUnchanged(run), summaryOf(run));
}

async function expectNothingPublic(sandbox, name, reason, options) {
  const run = await sandbox.runWorkflow(options);
  check(`5 ${name}: users see no new release`, !run.isGreen && run.output.includes(reason) && isPublicListUnchanged(run), summaryOf(run));
  return run;
}

async function checkVersions(sandbox) {
  const firstMerge = sandbox.merge("feat: first merge");
  const first = await expectRelease(sandbox, "first merge", "0.1.72");
  check("5 the build runs every check before it packages", first?.pnpmSteps.join() === "install,typecheck,lint,test,dist", first?.pnpmSteps.join());
  sandbox.merge("feat: second merge");
  await expectRelease(sandbox, "second merge", "0.1.73");
  await expectSkip(sandbox, "the same commit again");
  sandbox.merge("feat: waited and was replaced");
  sandbox.merge("feat: newest");
  const newest = await expectRelease(sandbox, "the newest of two waiting merges", "0.1.74");
  check("7 its notes hold both merges and nothing older", newest?.release.body.trim() === "- feat: newest\n- feat: waited and was replaced", JSON.stringify(newest?.release.body));
  await expectSkip(sandbox, "an old commit started again", { commitId: firstMerge });
}

async function checkTitles(sandbox) {
  for (const title of SHELL_TITLES) sandbox.merge(title);
  const run = await expectRelease(sandbox, "titles with shell characters", "0.1.75");
  const notes = run?.release.body ?? "";
  console.log(`     Notes on the release:\n${notes.trim().split("\n").map((line) => `     ${line}`).join("\n")}`);
  check("7 the notes hold the titles unchanged", notes.trim() === SHELL_TITLES.toReversed().map((title) => `- ${title}`).join("\n"));
  check("7 no title ran as a command", run?.pwnedFiles.length === 0, `files named pwned: ${run?.pwnedFiles.join() || "none"}`);
}

async function checkFailures(sandbox) {
  sandbox.merge("feat: meets every failure");
  for (const step of ["install", "typecheck", "lint", "test", "dist"]) {
    const run = await expectNothingPublic(sandbox, `pnpm ${step} fails`, `pnpm ${step} failed`, { pnpmFault: step });
    check(`5 pnpm ${step} fails: publish does not start`, !run.didPublishStart && run.pnpmSteps.at(-1) === step && run.changedFiles === "");
  }
  for (const [name, ghFault, reason] of [
    ["the upload breaks off", "upload-fails", "the upload broke off"],
    ["GitHub has another sha256", "wrong-digest", "but the local installer is"],
    ["GitHub refuses to publish", "publish-fails", "GitHub refused to publish"],
  ]) {
    await expectNothingPublic(sandbox, name, reason, { ghFault });
    check(`5 ${name}: no draft is left`, sandbox.drafts().length === 0, `drafts: ${sandbox.drafts().length}`);
  }
  const installerOf = (directory) => join(directory, DIST, installerNameOf("0.1.76"));
  await expectNothingPublic(sandbox, "the installer changed between the jobs", "but the build recorded", { betweenJobs: (directory) => writeFileSync(installerOf(directory), "changed") });
  await expectNothingPublic(sandbox, "release.json holds no real version", "is not a version like 1.2.3", { betweenJobs: (directory) => writeFileSync(join(directory, DIST, "release.json"), JSON.stringify({ version: "../../evil" })) });

  const uncleaned = await expectNothingPublic(sandbox, "the cleanup fails too", "The cleanup failed too", { ghFault: "wrong-digest-and-no-delete" });
  check("5 the cleanup fails too: the draft left behind is named", sandbox.drafts().length === 1 && uncleaned.output.includes("A draft of v0.1.76 may be left"));
  sandbox.saveReleases(sandbox.readReleases().filter((release) => !release.draft));

  sandbox.addDraft("v0.1.76", "kaii193");
  await expectNothingPublic(sandbox, "a person's draft of that version", "kaii193 already has a draft release");
  check("5 the person's draft is still there", sandbox.drafts().length === 1);
  sandbox.saveReleases(sandbox.readReleases().map((release) => (release.draft ? { ...release, author: { login: "github-actions[bot]" } } : release)));
  await expectRelease(sandbox, "after a draft left by a stopped run", "0.1.76");
  check("5 the leftover draft is gone", sandbox.drafts().length === 0);

  sandbox.merge("feat: published, but the answer was lost");
  const lost = await sandbox.runWorkflow({ ghFault: "publish-answer-lost" });
  check("5 the answer is lost after GitHub published: the public release is not deleted", !lost.isGreen && lost.after.publicTags.includes("v0.1.77"), summaryOf(lost));
}

async function checkHigherVersion(sandbox) {
  sandbox.merge("feat: a bigger step", "0.2.0");
  await expectRelease(sandbox, "a higher version in the app", "0.2.0");
  sandbox.merge("feat: after the bigger step");
  await expectRelease(sandbox, "the merge after it", "0.2.1");
}

const releaseByHand = (sandbox, args, additions = {}) => sandbox.runScript(sandbox.developer, ["scripts/release.mjs", ...args], { FAKE_GH_AUTHOR: "kaii193", ...additions });
const notesInPlan = (output) => /^Notes \(.*\n([\s\S]*?)\n\nSteps:$/m.exec(output)?.[1];
const printIndented = (text) => console.log(text.trim().split("\n").map((line) => `     ${line}`).join("\n"));

async function checkManualRelease(sandbox) {
  sandbox.merge("fix: released by hand");
  const byHand = (...args) => releaseByHand(sandbox, args);
  const masterBefore = sandbox.master();
  const plan = byHand();
  printIndented(plan.output);
  const isPlanOnly = sandbox.master() === masterBefore && !sandbox.publicTags().includes("v0.2.2") && sandbox.git("status", "--porcelain") === "";
  const hasOnlyNewTitles = plan.output.includes("- fix: released by hand") && !plan.output.includes("- feat: after the bigger step");
  check("9 by hand without --publish: plans the number after the newest tag, with the titles since then", plan.isGreen && plan.output.includes("Release 0.2.1 -> 0.2.2") && hasOnlyNewTitles && isPlanOnly);
  check("9 by hand with a version below the newest tag: refused", !byHand("--version", "0.2.0").isGreen);

  sandbox.git("config", "user.name", "Release check");
  sandbox.git("config", "user.email", "release-check@example.invalid");
  const published = byHand("--publish");
  const headTitle = sandbox.git("log", "-1", "--format=%s", sandbox.master());
  check("9 by hand with --publish: commits, pushes and publishes as before", published.isGreen && headTitle === "chore(release): v0.2.2" && sandbox.publicTags().includes("v0.2.2"), `${headTitle}; ${lastLines(published.output)}`);
  await expectSkip(sandbox, "the workflow after a release by hand");
  sandbox.merge("chore(release): v0.2.3", "0.2.3");
  await expectSkip(sandbox, "the workflow while a person is still publishing");
  sandbox.merge("fix: the version is taken while the build runs");
  await expectNothingPublic(sandbox, "the version is taken while the build runs", "is already on origin", { betweenJobs: () => sandbox.tagInOrigin("v0.2.3", sandbox.master()) });
}

async function checkManualNotesAfterWorkflow(sandbox) {
  sandbox.merge("feat: A raises the version", "0.3.0");
  sandbox.merge("feat: B merged before the workflow ran");
  await expectRelease(sandbox, "a raised version with one more merge after it", "0.3.0");
  sandbox.merge("fix: C after v0.3.0");
  const plan = releaseByHand(sandbox, []);
  printIndented(plan.output);
  const notes = notesInPlan(plan.output);
  check("9 by hand, newest tag equal to package.json on a later commit: lists only the changes after the tag", plan.isGreen && plan.output.includes("Release 0.3.0 -> 0.3.1") && notes === "- fix: C after v0.3.0", JSON.stringify(notes));
}

async function checkManualReleaseLosesVersion(sandbox) {
  const readState = () => ({ master: sandbox.master(), head: sandbox.git("rev-parse", "HEAD") });
  const before = readState();
  const run = releaseByHand(sandbox, ["--publish"], { FAKE_PNPM_TAG_DURING_DIST: "v0.3.1" });
  const after = readState();
  printIndented(run.output);
  const expectedOutput = ["> pnpm dist", "The tag v0.3.1 is already on origin", "Nothing was committed or published"];
  const isStoppedByTag = !run.isGreen && expectedOutput.every((text) => run.output.includes(text)) && !run.output.includes("> git commit");
  const isUntouched = after.master === before.master && after.head === before.head && sandbox.git("status", "--porcelain") === "";
  const isUnpublished = sandbox.drafts().length === 0 && !sandbox.publicTags().includes("v0.3.1");
  check("9 by hand, the tag appears during packaging: nothing is committed or pushed", isStoppedByTag && isUntouched && isUnpublished, `master on origin: ${before.master} before, ${after.master} after`);

  sandbox.merge("fix: D after v0.3.1");
  const next = releaseByHand(sandbox, ["--publish"]);
  const release = sandbox.readReleases().find((candidate) => candidate.tag_name === "v0.3.2" && !candidate.draft);
  check("9 by hand after that stop: the next version is published with only the new change", next.isGreen && release?.body.trim() === "- fix: D after v0.3.1", `${JSON.stringify(release?.body)}; ${lastLines(next.output)}`);
}

async function checkBehaviour(workflow) {
  const work = mkdtempSync(join(tmpdir(), "agent-fleet-release-workflow-"));
  console.log("\nThe release commands of both jobs in a temporary copy, with a fake pnpm and a fake gh:");
  try {
    const sandbox = createSandbox(work, workflow);
    for (const run of [checkVersions, checkTitles, checkFailures, checkHigherVersion, checkManualRelease, checkManualNotesAfterWorkflow, checkManualReleaseLosesVersion]) await run(sandbox);
  } finally {
    await deleteTemporaryFolder(work);
  }
}

try {
  const workflows = readWorkflows();
  const [checkWorkflow, releaseWorkflow] = workflows;
  checkPullRequestWorkflow(checkWorkflow);
  checkReleaseTriggers(releaseWorkflow);
  checkReleaseJobs(releaseWorkflow);
  checkRights(workflows);
  await checkBehaviour(releaseWorkflow);
} catch (error) {
  check("the check runs to its end", false, error.stack);
}
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
process.exitCode = results.every(Boolean) ? 0 : 1;
