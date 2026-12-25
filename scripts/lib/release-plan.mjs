const VERSION = /^\d+\.\d+\.\d+$/;
const VERSION_TAG_REF = /^refs\/tags\/v(\d+\.\d+\.\d+)(\^\{\})?$/;
const PACKAGE_PATH = "packages/app/package.json";

export const COMMIT_PLACEHOLDER = "<commit>";
export const COMMIT_STEP = "commit";

const STEPS_OF_STAGE = {
  build: ["set-version", "install", "typecheck", "lint", "test", "package"],
  publish: ["draft", "compare", "publish"],
};

export function isVersion(value) {
  return typeof value === "string" && VERSION.test(value);
}

export function nextPatchOf(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

export function isHigherVersion(candidate, current) {
  const currentParts = current.split(".").map(Number);
  const difference = candidate.split(".").map((part, index) => Number(part) - currentParts[index]).find((part) => part !== 0);
  return (difference ?? 0) > 0;
}

export function installerNameOf(version) {
  return `Agent-Fleet-Setup-${version}.exe`;
}

function releaseCommitTitleOf(version) {
  return `chore(release): v${version}`;
}

export function newestVersionTag(refs) {
  const commits = new Map();
  for (const [commit, ref] of refs) {
    const [, version, isPeeled] = VERSION_TAG_REF.exec(ref) ?? [];
    if (!version) continue;
    if (isPeeled || !commits.has(version)) commits.set(version, commit);
  }
  return [...commits].reduce((newest, [version, commit]) => (!newest || isHigherVersion(version, newest.version) ? { version, commit } : newest), null);
}

export function decideRelease({ packageVersion, newest, headTitle, isHeadReleased, isNewestInHead }) {
  const isPackageAhead = !newest || isHigherVersion(packageVersion, newest.version);
  if (newest && isHeadReleased) return { skip: `this commit is already in v${newest.version}, so there is nothing new to release.` };
  if (isPackageAhead && headTitle === releaseCommitTitleOf(packageVersion)) return { skip: `v${packageVersion} is being released by hand.` };
  if (newest && !isNewestInHead) return { problem: `The newest release v${newest.version} (${newest.commit.slice(0, 7)}) is not part of this commit's history.` };
  return { version: isPackageAhead ? packageVersion : nextPatchOf(newest.version) };
}

export function decideNotesBase({ packageVersion, newest, isNewestCommitLocal }) {
  if (!newest || isHigherVersion(packageVersion, newest.version)) return { currentVersion: packageVersion, sinceCommit: null };
  return { currentVersion: newest.version, sinceCommit: isNewestCommitLocal ? newest.commit : null };
}

export function findTakenVersionProblems({ version, tagRefs }) {
  if (tagRefs.some(([, ref]) => ref === `refs/tags/v${version}`)) return [`The tag v${version} is already on origin.`];
  const newest = newestVersionTag(tagRefs);
  if (newest && !isHigherVersion(version, newest.version)) return [`Version ${version} is not higher than the newest release ${newest.version}.`];
  return [];
}

export function findPublishProblems({ built, head, installerSha256, tagRefs }) {
  const problems = [];
  if (built.commit !== head) problems.push(`The installer was built from ${built.commit}, but this is ${head}.`);
  if (built.sha256 !== installerSha256) problems.push(`The installer's sha256 is ${installerSha256}, but the build recorded ${built.sha256}.`);
  return [...problems, ...findTakenVersionProblems({ version: built.version, tagRefs })];
}

export function notesFrom(commitTitles) {
  return [...new Set(commitTitles)].map((title) => `- ${title}`).join("\n");
}

export function findReleaseProblems({ status, branch, head, remoteMaster, remoteTags, version, currentVersion, notes }) {
  const problems = [];
  if (status.trim()) problems.push(`The working tree is not clean. Commit or remove these changes first:\n${status.trimEnd()}`);
  if (branch !== "master") problems.push(`You are on ${branch || "a detached commit"}, not on master.`);
  if (!remoteMaster) problems.push("origin has no master branch.");
  else if (head !== remoteMaster) problems.push(`Your commit ${head.slice(0, 7)} is not the latest master on origin (${remoteMaster.slice(0, 7)}). Pull or push first.`);
  if (!VERSION.test(version)) return [...problems, `"${version}" is not a version like 1.2.3.`];
  if (!isHigherVersion(version, currentVersion)) problems.push(`Version ${version} is not higher than the current ${currentVersion}.`);
  if (remoteTags.includes(`v${version}`)) problems.push(`The tag v${version} is already on origin.`);
  if (!notes.trim()) problems.push("There is nothing to say about this release: no commit since the last version. Pass --notes-file to write the notes yourself.");
  return problems;
}

export function setVersionIn(packageText, version) {
  return packageText.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`);
}

export function buildReleasePlan({ version, notesPath }) {
  const tag = `v${version}`;
  const installerPath = `packages/app/dist/${installerNameOf(version)}`;
  const run = (id, ...command) => ({ id, command });
  return [
    { id: "set-version", description: `write version ${version} to ${PACKAGE_PATH}` },
    run("install", "pnpm", "install", "--frozen-lockfile"),
    run("typecheck", "pnpm", "typecheck"),
    run("lint", "pnpm", "lint"),
    run("test", "pnpm", "test"),
    run("package", "pnpm", "dist"),
    run(COMMIT_STEP, "git", "commit", "-m", releaseCommitTitleOf(version), "--", PACKAGE_PATH),
    run("push", "git", "push", "origin", "HEAD:refs/heads/master"),
    run("draft", "gh", "release", "create", tag, installerPath, "--draft", "--target", COMMIT_PLACEHOLDER, "--title", tag, "--notes-file", notesPath),
    { id: "compare", description: `check that GitHub's size and sha256 equal ${installerPath}`, installerPath, tag },
    run("publish", "gh", "release", "edit", tag, "--draft=false", "--latest"),
  ];
}

export function stepsOfStage(plan, stage) {
  return plan.filter((step) => STEPS_OF_STAGE[stage].includes(step.id));
}

export function describeStep(step) {
  if (step.description) return step.description;
  return step.command.map((part) => (/[\s()<>]/.test(part) ? `"${part}"` : part)).join(" ");
}
