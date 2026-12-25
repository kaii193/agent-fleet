import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  buildReleasePlan,
  COMMIT_PLACEHOLDER,
  COMMIT_STEP,
  decideNotesBase,
  decideRelease,
  describeStep,
  findPublishProblems,
  findReleaseProblems,
  findTakenVersionProblems,
  installerNameOf,
  isVersion,
  newestVersionTag,
  nextPatchOf,
  notesFrom,
  setVersionIn,
  stepsOfStage,
} from "./lib/release-plan.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const PACKAGE_FILE = join(ROOT, "packages", "app", "package.json");
const DIST = join(ROOT, "packages", "app", "dist");
const BUILT_RELEASE_FILE = join(DIST, "release.json");
const BUILT_NOTES_FILE = join(DIST, "release-notes.md");
const WORKFLOW_AUTHOR = "github-actions[bot]";
const NOTES_PLACEHOLDER = "<notes file>";
const DIGEST_ATTEMPTS = 10;
const DIGEST_INTERVAL_MS = 3_000;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

class ReleaseError extends Error {}

function programFor(name) {
  if (name !== "gh") return { file: name, prefix: [] };
  const configured = process.env.AGENT_FLEET_GH;
  if (configured && /\.(mjs|js)$/.test(configured)) return { file: process.execPath, prefix: [configured] };
  return { file: configured ?? "gh", prefix: [] };
}

function read(name, ...args) {
  const { file, prefix } = programFor(name);
  const result = spawnSync(file, [...prefix, ...args], { cwd: ROOT, encoding: "utf8", windowsHide: true, maxBuffer: MAX_OUTPUT_BYTES });
  if (result.status !== 0) throw new ReleaseError(`${name} ${args.join(" ")} failed: ${(result.stderr || result.error?.message || "").trim()}`);
  return result.stdout.trimEnd();
}

function run([name, ...args]) {
  const { file, prefix } = programFor(name);
  const isCommandScript = name === "pnpm" && process.platform === "win32";
  const result = spawnSync(file, [...prefix, ...args], { cwd: ROOT, stdio: "inherit", shell: isCommandScript });
  if (result.status !== 0) throw new ReleaseError(`${name} ${args[0]} failed${result.error ? `: ${result.error.message}` : ""}`);
}

function remoteRefs(...patterns) {
  return read("git", "ls-remote", "origin", ...patterns)
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));
}

function hasCommit(commit) {
  return spawnSync("git", ["cat-file", "-e", `${commit}^{commit}`], { cwd: ROOT, stdio: "ignore", windowsHide: true }).status === 0;
}

function isAncestor(ancestor, descendant) {
  const { status, stderr } = spawnSync("git", ["merge-base", "--is-ancestor", ancestor, descendant], { cwd: ROOT, encoding: "utf8", windowsHide: true });
  if (status === 0 || status === 1) return status === 0;
  throw new ReleaseError(`Could not compare ${ancestor} with ${descendant}: ${(stderr ?? "").trim()}`);
}

function commitTitlesSince(commit) {
  return read("git", "log", "--no-merges", "--format=%s", `${commit}..HEAD`).split("\n").filter(Boolean);
}

function commitTitlesSinceLastVersion() {
  const lastVersionCommit = read("git", "log", "-1", "--format=%H", '-G"version":', "--", "packages/app/package.json");
  if (lastVersionCommit) return commitTitlesSince(lastVersionCommit);
  return read("git", "log", "--no-merges", "--format=%s", "HEAD").split("\n").filter(Boolean);
}

function readPackageVersion() {
  return JSON.parse(readFileSync(PACKAGE_FILE, "utf8")).version;
}

function sha256Of(content) {
  return createHash("sha256").update(content).digest("hex");
}

function releasesOf(tag) {
  return JSON.parse(read("gh", "api", "repos/{owner}/{repo}/releases?per_page=100")).filter((release) => release.tag_name === tag);
}

async function assertUploadIsExact({ installerPath, tag }) {
  const content = readFileSync(join(ROOT, installerPath));
  const digest = `sha256:${sha256Of(content)}`;
  for (let attempt = 0; attempt < DIGEST_ATTEMPTS; attempt += 1) {
    const asset = releasesOf(tag)[0]?.assets.find((candidate) => candidate.name === basename(installerPath));
    if (asset?.digest) {
      if (asset.digest === digest && asset.size === content.length) return;
      throw new ReleaseError(`GitHub has ${asset.digest} (${asset.size} bytes), but the local installer is ${digest} (${content.length} bytes)`);
    }
    await new Promise((done) => setTimeout(done, DIGEST_INTERVAL_MS));
  }
  throw new ReleaseError(`GitHub shows no checksum for ${basename(installerPath)}`);
}

async function runStep(step, version) {
  if (step.id === "set-version") writeFileSync(PACKAGE_FILE, setVersionIn(readFileSync(PACKAGE_FILE, "utf8"), version));
  else if (step.id === "compare") await assertUploadIsExact(step);
  else run(step.command.map((part) => (part === COMMIT_PLACEHOLDER ? read("git", "rev-parse", "HEAD") : part)));
}

function assertVersionIsStillFree(version) {
  const problems = findTakenVersionProblems({ version, tagRefs: remoteRefs("refs/tags/*") });
  if (problems.length > 0) throw new ReleaseError(`Refused:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
}

async function publish(version, notes) {
  const work = mkdtempSync(join(tmpdir(), "agent-fleet-release-"));
  const notesPath = join(work, "notes.md");
  writeFileSync(notesPath, notes);
  const originalPackage = readFileSync(PACKAGE_FILE, "utf8");
  const finished = [];
  try {
    for (const step of buildReleasePlan({ version, notesPath })) {
      if (step.id === COMMIT_STEP) assertVersionIsStillFree(version);
      console.log(`\n> ${describeStep(step)}`);
      await runStep(step, version);
      finished.push(step.id);
    }
  } catch (error) {
    if (!finished.includes(COMMIT_STEP)) {
      writeFileSync(PACKAGE_FILE, originalPackage);
      throw new ReleaseError(`${error.message}\nNothing was committed or published; packages/app/package.json is back to what it was.`);
    }
    throw new ReleaseError(`${error.message}\nAlready done: ${finished.join(", ")}. The release is not public. Finish or undo the rest by hand.`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function runSteps(steps, version) {
  for (const step of steps) {
    console.log(`\n> ${describeStep(step)}`);
    await runStep(step, version);
  }
}

function tellWorkflow(shouldPublish) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `should-publish=${shouldPublish}\n`);
}

async function buildStage() {
  const newest = newestVersionTag(remoteRefs("refs/tags/*"));
  const headTitle = read("git", "log", "-1", "--format=%s");
  const { version, skip, problem } = decideRelease({
    packageVersion: readPackageVersion(),
    newest,
    headTitle,
    isHeadReleased: newest !== null && isAncestor("HEAD", newest.commit),
    isNewestInHead: newest !== null && isAncestor(newest.commit, "HEAD"),
  });
  if (problem) throw new ReleaseError(problem);
  if (skip) {
    console.log(`Nothing to release: ${skip}`);
    tellWorkflow(false);
    return;
  }

  const titles = newest ? commitTitlesSince(newest.commit) : commitTitlesSinceLastVersion();
  const notes = notesFrom(titles.length > 0 ? titles : [headTitle]);
  console.log(`Build ${version} (newest release: ${newest?.version ?? "none"})\n\nNotes:\n${notes}`);
  const originalPackage = readFileSync(PACKAGE_FILE, "utf8");
  try {
    await runSteps(stepsOfStage(buildReleasePlan({ version, notesPath: BUILT_NOTES_FILE }), "build"), version);
  } finally {
    writeFileSync(PACKAGE_FILE, originalPackage);
  }

  const installerName = installerNameOf(version);
  const sha256 = sha256Of(readFileSync(join(DIST, installerName)));
  writeFileSync(BUILT_NOTES_FILE, `${notes}\n`);
  writeFileSync(BUILT_RELEASE_FILE, `${JSON.stringify({ version, commit: read("git", "rev-parse", "HEAD"), sha256 }, null, 2)}\n`);
  tellWorkflow(true);
  console.log(`\nBuilt ${installerName} (sha256 ${sha256}). Nothing was published.`);
}

function deleteRelease({ id }) {
  read("gh", "api", "-X", "DELETE", `repos/{owner}/{repo}/releases/${id}`);
}

function isWorkflowDraft(release) {
  return release.draft && release.author?.login === WORKFLOW_AUTHOR;
}

function deleteLeftoverDrafts(tag) {
  const releases = releasesOf(tag);
  const foreign = releases.find((release) => !isWorkflowDraft(release));
  if (foreign) throw new ReleaseError(`Refused: ${foreign.author?.login ?? "someone"} already has a ${foreign.draft ? "draft " : ""}release for ${tag}. Publish or delete it first.`);
  releases.forEach(deleteRelease);
}

function cleanUpFailedPublish(tag) {
  try {
    const releases = releasesOf(tag);
    if (releases.some((release) => !release.draft)) return `${tag} is public on GitHub, so it was left as it is. Check it on the Releases page.`;
    const drafts = releases.filter(isWorkflowDraft);
    drafts.forEach(deleteRelease);
    return drafts.length > 0 ? `${tag} is not public and its draft was deleted.` : `${tag} is not public and has no draft from this workflow.`;
  } catch (error) {
    return `The cleanup failed too: ${error.message}\nA draft of ${tag} may be left on the Releases page. The next run deletes it.`;
  }
}

async function publishStage() {
  const built = JSON.parse(readFileSync(BUILT_RELEASE_FILE, "utf8"));
  if (!isVersion(built?.version)) throw new ReleaseError(`Refused: ${JSON.stringify(built?.version)} in release.json is not a version like 1.2.3.`);
  const { version } = built;
  const problems = findPublishProblems({
    built,
    head: read("git", "rev-parse", "HEAD"),
    installerSha256: sha256Of(readFileSync(join(DIST, installerNameOf(version)))),
    tagRefs: remoteRefs("refs/tags/*"),
  });
  if (problems.length > 0) throw new ReleaseError(`Refused:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);

  const tag = `v${version}`;
  deleteLeftoverDrafts(tag);
  try {
    await runSteps(stepsOfStage(buildReleasePlan({ version, notesPath: BUILT_NOTES_FILE }), "publish"), version);
  } catch (error) {
    throw new ReleaseError(`${error.message}\n${cleanUpFailedPublish(tag)}`, { cause: error });
  }
  console.log(`\nPublished ${tag}.`);
}

const STAGES = new Map([["build", buildStage], ["publish", publishStage]]);

async function runStage({ stage, ...manualOptions }) {
  const runSelectedStage = STAGES.get(stage);
  if (!runSelectedStage) throw new ReleaseError(`Refused: "${stage}" is not a stage. Use ${[...STAGES.keys()].join(" or ")}.`);
  if (Object.values(manualOptions).some(Boolean)) throw new ReleaseError("Refused: --stage takes no other option.");
  await runSelectedStage();
}

function readManualBase(packageVersion) {
  const newest = newestVersionTag(remoteRefs("refs/tags/*"));
  const { currentVersion, sinceCommit } = decideNotesBase({ packageVersion, newest, isNewestCommitLocal: newest !== null && hasCommit(newest.commit) });
  return { currentVersion, readTitles: sinceCommit ? () => commitTitlesSince(sinceCommit) : commitTitlesSinceLastVersion };
}

async function release() {
  const { values } = parseArgs({ options: { version: { type: "string" }, "notes-file": { type: "string" }, publish: { type: "boolean", default: false }, stage: { type: "string" } } });
  if (values.stage !== undefined) {
    await runStage(values);
    return;
  }
  const { currentVersion, readTitles } = readManualBase(readPackageVersion());
  const version = values.version ?? nextPatchOf(currentVersion);
  const notes = values["notes-file"] ? readFileSync(resolve(values["notes-file"]), "utf8") : notesFrom(readTitles());
  const problems = findReleaseProblems({
    status: read("git", "status", "--porcelain"),
    branch: read("git", "branch", "--show-current"),
    head: read("git", "rev-parse", "HEAD"),
    remoteMaster: remoteRefs("refs/heads/master")[0]?.[0] ?? null,
    remoteTags: remoteRefs("refs/tags/*").map(([, ref]) => ref.replace("refs/tags/", "")),
    version,
    currentVersion,
    notes,
  });
  if (problems.length > 0) throw new ReleaseError(`Refused:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);

  console.log(`Release ${currentVersion} -> ${version}\n\nNotes (the repository is public, read them carefully):\n${notes}\n\nSteps:`);
  for (const [index, step] of buildReleasePlan({ version, notesPath: values["notes-file"] ?? NOTES_PLACEHOLDER }).entries()) console.log(`${index + 1}. ${describeStep(step)}`);
  if (!values.publish) {
    console.log("\nThis was only the plan; nothing changed. Run it again with --publish to release.");
    return;
  }
  read("gh", "auth", "status");
  await publish(version, notes);
  console.log(`\nPublished v${version}.`);
}

release().catch((error) => {
  console.error(error instanceof ReleaseError ? error.message : error);
  process.exitCode = 1;
});
