import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemLandingGit } from "../../packages/daemon/src/task-landing.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const results: boolean[] = [];
const check = (name: string, passed: boolean, detail: string) => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name} — ${detail}`);
};

const repo = mkdtempSync(join(tmpdir(), "agent-fleet-commit-identity-"));
git(repo, "init", "-q", "-b", "main");
writeFileSync(join(repo, "a.txt"), "one\n");
git(repo, "add", "a.txt");
git(repo, "commit", "-q", "-m", "chore: seed");
const base = git(repo, "rev-parse", "HEAD");
writeFileSync(join(repo, "a.txt"), "two\n");

const committed = await systemLandingGit.commitAll(repo, "feat(memory): let findy remember customers\n\n* feat(memory): add worker heartbeat\nCo-authored-by: agent-fleet <agent-fleet@localhost>", base);
const configured = `${git(repo, "config", "user.name")} <${git(repo, "config", "user.email")}>`;
const author = git(repo, "log", "-1", "--format=%an <%ae>");
const message = git(repo, "log", "-1", "--format=%B");

check("a landing commit is made", committed, `ahead of base: ${committed}`);
check("it is authored by the git identity configured on the machine, not agent-fleet", author === configured && !author.includes("agent-fleet@localhost"), author === configured ? "configured identity" : author);
check("its message is the header line only: no body and no Co-authored-by", message === "feat(memory): let findy remember customers", JSON.stringify(message));

const failed = results.filter((passed) => !passed).length;
console.log(`${results.length - failed}/${results.length} checks passed`);
process.exit(failed > 0 ? 1 : 0);
