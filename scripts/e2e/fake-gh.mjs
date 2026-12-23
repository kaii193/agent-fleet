import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const git = (cwd, ...gitArgs) => execFileSync("git", gitArgs, { cwd, encoding: "utf8" }).trim();
const origin = git(process.cwd(), "remote", "get-url", "origin");
const ledgerPath = join(dirname(origin), "fake-prs.json");
const ledger = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : [];
const save = () => writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2));
const option = (name) => args[args.indexOf(name) + 1];

function mergeIntoBase(pr) {
  const clone = mkdtempSync(join(tmpdir(), "fake-gh-"));
  try {
    git(clone, "clone", "-q", "--branch", pr.base, origin, ".");
    git(clone, "fetch", "-q", "origin", pr.head);
    git(clone, "merge", "-q", "--squash", "FETCH_HEAD");
    git(clone, "-c", "user.name=ci", "-c", "user.email=ci@example.invalid", "commit", "-q", "--allow-empty", "-m", pr.title);
    git(clone, "push", "-q", "origin", pr.base);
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
