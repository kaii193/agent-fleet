import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { parseArgs } from "node:util";

const { FAKE_GH_STATE: statePath, FAKE_GH_ORIGIN: originPath, FAKE_GH_FAULT: fault, FAKE_GH_AUTHOR: author = "github-actions[bot]" } = process.env;
const WRONG_DIGEST = `sha256:${"0".repeat(64)}`;

function fail(message) {
  console.error(`fake gh: ${message}`);
  process.exit(1);
}

const readReleases = () => (existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : []);
const saveReleases = (releases) => writeFileSync(statePath, JSON.stringify(releases, null, 2));

function describeAsset(path) {
  const content = readFileSync(path);
  const digest = fault?.startsWith("wrong-digest") ? WRONG_DIGEST : `sha256:${createHash("sha256").update(content).digest("hex")}`;
  return { name: basename(path), size: content.length, digest, browser_download_url: `https://github.com/fake/${basename(path)}` };
}

function createRelease(args) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { draft: { type: "boolean" }, target: { type: "string" }, title: { type: "string" }, "notes-file": { type: "string" } },
  });
  const [tag, installerPath] = positionals;
  if (!values.draft) fail("only drafts are created");
  const releases = readReleases();
  const release = {
    id: Math.max(0, ...releases.map(({ id }) => id)) + 1,
    tag_name: tag,
    draft: true,
    prerelease: false,
    target_commitish: values.target,
    body: readFileSync(values["notes-file"], "utf8"),
    author: { login: author },
    assets: fault === "upload-fails" ? [] : [describeAsset(installerPath)],
  };
  saveReleases([release, ...releases]);
  if (fault === "upload-fails") fail("the upload broke off");
}

function publishRelease([tag, ...options]) {
  if (!options.includes("--draft=false")) fail("only --draft=false is known");
  if (fault === "publish-fails") fail("GitHub refused to publish");
  const releases = readReleases();
  const release = releases.find((candidate) => candidate.tag_name === tag && candidate.draft);
  if (!release) fail(`no draft for ${tag}`);
  execFileSync("git", ["--git-dir", originPath, "update-ref", `refs/tags/${tag}`, release.target_commitish]);
  saveReleases(releases.map((candidate) => (candidate === release ? { ...candidate, draft: false } : candidate)));
  if (fault === "publish-answer-lost") fail("the connection broke after GitHub published");
}

function callApi(args) {
  if (args[0] === "-X" && args[1] === "DELETE") {
    if (fault === "wrong-digest-and-no-delete") fail("GitHub refused to delete");
    const id = Number(args[2].split("/").at(-1));
    saveReleases(readReleases().filter((release) => release.id !== id));
    return;
  }
  console.log(JSON.stringify(readReleases()));
}

const [command, action, ...rest] = process.argv.slice(2);
if (command === "auth") process.exit(0);
else if (command === "api") callApi([action, ...rest]);
else if (command === "release" && action === "create") createRelease(rest);
else if (command === "release" && action === "edit") publishRelease(rest);
else fail(`unknown command: ${process.argv.slice(2).join(" ")}`);
