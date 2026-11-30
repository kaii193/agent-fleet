import { execFile } from "node:child_process";

export class GitCommandError extends Error {
  override name = "GitCommandError";
}

export interface GitClient {
  resolveRepoRoot(path: string): Promise<string>;
  readHeadCommit(repoPath: string): Promise<string>;
}

export function runGit(args: readonly string[], cwd: string, env?: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, env: env ?? process.env, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new GitCommandError(`git ${args.join(" ")} failed in ${cwd}: ${stderr.trim() || error.message}`, { cause: error }));
        return;
      }
      resolve(stdout);
    });
  });
}

export const systemGit: GitClient = {
  async resolveRepoRoot(path) {
    return (await runGit(["rev-parse", "--show-toplevel"], path)).trim();
  },
  async readHeadCommit(repoPath) {
    return (await runGit(["rev-parse", "HEAD"], repoPath)).trim();
  },
};
