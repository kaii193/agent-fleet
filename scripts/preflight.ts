import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import type { Project } from "@agent-fleet/shared";
import { hasNoTests, isCheckCommand, runChecks } from "../packages/daemon/src/check-compare.ts";
import { deleteRunWorktree, worktreeBranchName } from "../packages/daemon/src/worktree-cleanup.ts";
import { prepareRunWorktree, runWorktreePath } from "../packages/daemon/src/worktree-prep.ts";
import { requestDaemon } from "./lib/daemon-client.mjs";

interface TeamAgent {
  role: string;
  repositories?: string[];
  allowedCommands?: string[];
}

interface TeamRepository {
  name: string;
  link?: string[];
  targetBranch?: string | null;
}

interface TeamFile {
  agents: TeamAgent[];
  repositories: TeamRepository[];
}

const PIPE = `\\\\.\\pipe\\agent-fleet-${userInfo().username}`;
const DEFAULT_TARGET = "main";
const only = process.argv.slice(2);

const teamStatus = (await requestDaemon(PIPE, "getTeamFile", {})) as { path: string | null };
if (!teamStatus.path) throw new Error("The daemon has no team file; nothing to check");
const team = JSON.parse(readFileSync(teamStatus.path, "utf8")) as TeamFile;
const projects = (await requestDaemon(PIPE, "listProjects", {})) as Project[];

function commandsFor(repository: string): string[] {
  const developers = team.agents.filter((agent) => agent.role === "dev");
  const own = developers.find((agent) => agent.repositories?.includes(repository));
  const general = developers.find((agent) => (agent.repositories ?? []).length === 0);
  return ((own ?? general)?.allowedCommands ?? []).filter(isCheckCommand);
}

let failures = 0;
for (const repository of team.repositories.filter((candidate) => only.length === 0 || only.includes(candidate.name))) {
  const project = projects.find((candidate) => candidate.name === repository.name);
  const commands = commandsFor(repository.name);
  if (!project || commands.length === 0) {
    console.log(`- ${repository.name}: skipped (${project ? "no allowed check commands" : "not registered with the daemon"})`);
    continue;
  }
  const target = repository.targetBranch ?? DEFAULT_TARGET;
  execFileSync("git", ["fetch", "--quiet", "origin", target], { cwd: project.repoPath });
  const name = `preflight-${Date.now()}`;
  const worktreePath = runWorktreePath(project.repoPath, name);
  try {
    await prepareRunWorktree(project.repoPath, name, worktreeBranchName(name), repository.link ?? [], `origin/${target}`);
    for (const result of await runChecks(commands, worktreePath)) {
      const isPassed = result.exitCode === 0 && !result.isTimedOut;
      const isEmpty = hasNoTests(result);
      if (!isPassed && !isEmpty) failures += 1;
      const lastLine = result.tail.split(/\r?\n/).filter(Boolean).at(-1) ?? "";
      const verdict = isPassed ? "PASS" : isEmpty ? "NO TESTS (the branch keeps none)" : "FAIL";
      console.log(`- ${repository.name} @ origin/${target}: \`${result.command}\` ${verdict} — ${lastLine.slice(0, 200)}`);
      if (!isPassed && !isEmpty) console.log(result.tail.split(/\r?\n/).slice(-15).map((line) => `    ${line}`).join("\n"));
    }
  } finally {
    await deleteRunWorktree({ repoPath: project.repoPath, worktreePath, worktreeName: name }, true);
  }
}
console.log(failures === 0 ? "Preflight passed: agents will see a working repository." : `Preflight found ${failures} failing check(s): fix them before restarting the daemon.`);
process.exit(failures === 0 ? 0 : 1);
