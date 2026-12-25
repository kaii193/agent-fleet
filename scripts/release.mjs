import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { buildReleasePlan, COMMIT_PLACEHOLDER, COMMIT_STEP, describeStep, findReleaseProblems, nextPatchOf, notesFrom, setVersionIn } from "./lib/release-plan.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const PACKAGE_FILE = join(ROOT, "packages", "app", "package.json");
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

function commitTitlesSinceLastVersion() {
  const lastVersionCommit = read("git", "log", "-1", "--format=%H", '-G"version":', "--", "packages/app/package.json");
  const range = lastVersionCommit ? [`${lastVersionCommit}..HEAD`] : ["HEAD"];
  return read("git", "log", "--no-merges", "--format=%s", ...range).split("\n").filter(Boolean);
}

async function assertUploadIsExact({ installerPath, tag }) {
  const content = readFileSync(join(ROOT, installerPath));
  const digest = `sha256:${createHash("sha256").update(content).digest("hex")}`;
  for (let attempt = 0; attempt < DIGEST_ATTEMPTS; attempt += 1) {
    const releases = JSON.parse(read("gh", "api", "repos/{owner}/{repo}/releases?per_page=10"));
    const asset = releases.find((release) => release.tag_name === tag)?.assets.find((candidate) => candidate.name === basename(installerPath));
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

async function publish(version, notes) {
  const work = mkdtempSync(join(tmpdir(), "agent-fleet-release-"));
  const notesPath = join(work, "notes.md");
  writeFileSync(notesPath, notes);
  const originalPackage = readFileSync(PACKAGE_FILE, "utf8");
  const finished = [];
  try {
    for (const step of buildReleasePlan({ version, notesPath })) {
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

async function release() {
  const { values } = parseArgs({ options: { version: { type: "string" }, "notes-file": { type: "string" }, publish: { type: "boolean", default: false } } });
  const currentVersion = JSON.parse(readFileSync(PACKAGE_FILE, "utf8")).version;
  const version = values.version ?? nextPatchOf(currentVersion);
  const notes = values["notes-file"] ? readFileSync(resolve(values["notes-file"]), "utf8") : notesFrom(commitTitlesSinceLastVersion());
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
