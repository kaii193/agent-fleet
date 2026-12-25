import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const LIST_RELEASE_POLL_MS = 100;
const args = process.argv.slice(2);
const listReleaseFile = process.env.AGENT_FLEET_FAKE_GH_LIST_RELEASE;
if (listReleaseFile && args[0] === "pr" && args[1] === "list") {
  while (!existsSync(listReleaseFile)) await wait(LIST_RELEASE_POLL_MS);
}
const git = (cwd, ...gitArgs) => execFileSync("git", gitArgs, { cwd, encoding: "utf8" }).trim();
const origin = git(process.cwd(), "remote", "get-url", "origin");
const ledgerPath = join(dirname(origin), "fake-prs.json");
const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : [];
const save = () => writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
const option = (name) => args[args.indexOf(name) + 1];
const callLogPath = join(dirname(origin), "fake-gh-calls.log");
const commentsPath = join(dirname(origin), "fake-comments.json");
const PULL_REQUEST_API = /^repos\/\{owner\}\/\{repo\}\/pulls\/(\d+)$/;
const NEW_COMMENT_API = /^repos\/\{owner\}\/\{repo\}\/issues\/(\d+)\/comments$/;
const OLD_COMMENT_API = /^repos\/\{owner\}\/\{repo\}\/issues\/comments\/(\d+)$/;
if (existsSync(callLogPath)) appendFileSync(callLogPath, `${args.join(" ").replace(/\s+/g, " ").slice(0, 300)}\n`);

const headOf = (pr) => git(process.cwd(), "ls-remote", "origin", `refs/heads/${pr.head}`).split(/\s+/)[0] ?? "";
const findPullRequest = (reference) => ledger.find((candidate) => String(candidate.number) === reference || reference.endsWith(`/pr/${candidate.number}`));
const readComments = () => (existsSync(commentsPath) ? JSON.parse(readFileSync(commentsPath, "utf8")) : []);
const saveComments = (comments) => writeFileSync(commentsPath, JSON.stringify(comments, null, 2));
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

function commitOf(ref) {
  try {
    return git(origin, "rev-parse", "-q", "--verify", ref);
  } catch {
    return null;
  }
}

function changedFilesOf(pr) {
  if (!commitOf(`refs/heads/${pr.base}`) || !commitOf(`refs/heads/${pr.head}`)) return [];
  return git(origin, "-c", "core.quotepath=off", "diff", "--name-only", `refs/heads/${pr.base}...refs/heads/${pr.head}`).split("\n").filter(Boolean);
}

function filesOf(pr) {
  const files = changedFilesOf(pr);
  return (files.length > 0 ? files : ["src/feature.ts"]).map((path) => ({ path }));
}

function listEntryOf(pr) {
  const headRefOid = headOf(pr);
  git(origin, "update-ref", `refs/pull/${pr.number}/head`, headRefOid);
  return {
    number: pr.number,
    title: pr.title,
    url: `https://fake.invalid/pr/${pr.number}`,
    body: pr.body,
    headRefName: pr.head,
    headRefOid,
    baseRefName: pr.base,
    isDraft: pr.draft === true,
    labels: [],
    mergeable: pr.mergeable ?? "MERGEABLE",
    statusCheckRollup: pr.checks ?? [],
    files: filesOf(pr),
  };
}

function answerFieldsOf(pr, fields) {
  const known = { body: pr.body, state: pr.state, isDraft: pr.draft === true, mergeable: pr.mergeable ?? "MERGEABLE", statusCheckRollup: pr.checks ?? [], mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null, baseRefName: pr.base };
  return Object.fromEntries(fields.split(",").map((field) => [field, known[field]]));
}

function changeField(pr, assignment) {
  const [field, value] = [assignment.slice(0, assignment.indexOf("=")), assignment.slice(assignment.indexOf("=") + 1)];
  if (field !== "base") fail(`fake gh does not change ${field}`);
  if (!commitOf(`refs/heads/${value}`)) fail(`gh: Validation Failed: base ${value} does not exist (HTTP 422)`);
  if (pr.state !== "OPEN") fail("gh: Cannot change the base branch of a closed pull request (HTTP 422)");
  pr.base = value;
}

function callApi() {
  const path = args.find((argument) => argument.startsWith("repos/")) ?? "";
  const method = args.includes("-X") ? option("-X") : "GET";
  const pullNumber = PULL_REQUEST_API.exec(path)?.[1];
  if (method === "PATCH" && pullNumber) {
    const pr = findPullRequest(pullNumber);
    if (pr.refuseWrite) fail("gh: Resource not accessible by personal access token (HTTP 403)");
    if (args.includes("--input")) pr.body = JSON.parse(readFileSync(option("--input"), "utf8")).body;
    else changeField(pr, option("-f"));
    save();
    console.log(JSON.stringify({ number: pr.number, body: pr.body, base: { ref: pr.base }, state: pr.state }));
    return;
  }
  const comments = readComments();
  const commented = NEW_COMMENT_API.exec(path)?.[1];
  if (method === "GET" && commented) {
    console.log(comments.filter((comment) => comment.pullRequest === Number(commented)).map((comment) => comment.id).join("\n"));
    return;
  }
  const body = option("-f").replace(/^body=/, "");
  if (method === "POST" && commented) return saveComments([...comments, { id: comments.length + 1, pullRequest: Number(commented), body }]);
  const updated = OLD_COMMENT_API.exec(path)?.[1];
  if (method === "PATCH" && updated) return saveComments(comments.map((comment) => (comment.id === Number(updated) ? { ...comment, body } : comment)));
  fail(`fake gh does not handle: ${args.join(" ")}`);
}

function mergeAtCommit(pr) {
  const wanted = option("--match-head-commit");
  if (pr.state !== "OPEN") fail(`Pull request #${pr.number} is not open`);
  if (headOf(pr) !== wanted) fail("Head branch was modified. Review and try the merge again.");
  mergeIntoBase(pr);
  pr.mergedAtCommit = wanted;
  save();
}

function mergeIntoBase(pr) {
  const clone = mkdtempSync(join(tmpdir(), "fake-gh-"));
  try {
    git(clone, "clone", "-q", "--branch", pr.base, origin, ".");
    git(clone, "fetch", "-q", "origin", pr.head);
    git(clone, "merge", "-q", "--squash", "FETCH_HEAD");
    git(clone, "-c", "user.name=ci", "-c", "user.email=ci@example.invalid", "commit", "-q", "--allow-empty", "-m", pr.title);
    git(clone, "push", "-q", "origin", pr.base);
    pr.mergeCommit = git(clone, "rev-parse", "HEAD");
  } finally {
    rmSync(clone, { recursive: true, force: true });
  }
  pr.state = "MERGED";
}

if (args[0] === "pr" && args[1] === "create") {
  const pr = { number: ledger.length + 1, base: option("--base"), head: option("--head"), title: option("--title"), body: readFileSync(option("--body-file"), "utf8"), state: "OPEN", autoMerge: false, draft: args.includes("--draft"), createdAt: new Date().toISOString(), checks: [] };
  ledger.push(pr);
  save();
  console.log(`https://fake.invalid/pr/${pr.number}`);
} else if (args[0] === "issue" && args[1] === "create") {
  const issuesPath = join(dirname(origin), "fake-issues.json");
  const issues = existsSync(issuesPath) ? JSON.parse(readFileSync(issuesPath, "utf8")) : [];
  const issue = { number: 700 + issues.length + 1, title: option("--title"), body: option("--body") };
  issues.push(issue);
  writeFileSync(issuesPath, JSON.stringify(issues, null, 2));
  console.log(`https://fake.invalid/issues/${issue.number}`);
} else if (args[0] === "api") {
  callApi();
} else if (args[0] === "pr" && args[1] === "list") {
  console.log(JSON.stringify(ledger.filter((pr) => pr.state === "OPEN").map(listEntryOf)));
} else if (args[0] === "pr" && args[1] === "diff") {
  console.log(`diff of #${findPullRequest(args[2]).number}`);
} else if (args[0] === "pr" && args[1] === "merge" && args.includes("--match-head-commit")) {
  mergeAtCommit(findPullRequest(args[2]));
} else if (args[0] === "pr" && args[1] === "merge") {
  const pr = ledger.find((candidate) => args[2].endsWith(`/pr/${candidate.number}`));
  pr.autoMerge = args.includes("--auto");
  pr.method = args.find((arg) => ["--squash", "--merge", "--rebase"].includes(arg));
  save();
} else if (args[0] === "pr" && args[1] === "view" && option("--json") === "createdAt,statusCheckRollup") {
  const pr = ledger.find((candidate) => args[2].endsWith(`/pr/${candidate.number}`));
  console.log(JSON.stringify({ createdAt: pr.createdAt, statusCheckRollup: pr.checks ?? [] }));
} else if (args[0] === "pr" && args[1] === "view" && option("--json") === "headRefOid") {
  const pr = ledger.find((candidate) => args[2].endsWith(`/pr/${candidate.number}`));
  const head = git(process.cwd(), "ls-remote", "origin", `refs/heads/${pr.head}`).split(/\s+/)[0] ?? "";
  console.log(JSON.stringify({ headRefOid: head }));
} else if (args[0] === "pr" && args[1] === "view" && option("--json") !== "state") {
  const answer = answerFieldsOf(findPullRequest(args[2]), option("--json"));
  console.log(args.includes("--jq") ? answer[option("--json")] : JSON.stringify(answer));
} else if (args[0] === "pr" && args[1] === "view") {
  const pr = ledger.find((candidate) => args[2].endsWith(`/pr/${candidate.number}`));
  if (pr.state === "OPEN" && (pr.autoMerge || pr.humanApproved)) {
    mergeIntoBase(pr);
    save();
  }
  console.log(pr.state);
} else {
  console.error(`fake gh does not handle: ${args.join(" ")}`);
  process.exit(1);
}
