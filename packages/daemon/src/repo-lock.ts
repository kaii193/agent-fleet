import { normalize, sep } from "node:path";
import type { LandingGit } from "./task-landing.ts";

const WORKTREES_SEGMENT = `${sep}.claude${sep}worktrees${sep}`;

export function repoKeyOf(path: string): string {
  const normalized = normalize(path).toLowerCase();
  const index = normalized.indexOf(WORKTREES_SEGMENT);
  return index === -1 ? normalized : normalized.slice(0, index);
}

export class RepoLock {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(path: string, work: () => Promise<T>): Promise<T> {
    const key = repoKeyOf(path);
    const next = (this.tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.tails.set(
      key,
      next.catch(() => undefined),
    );
    return next;
  }
}

export function lockLandingGit(git: LandingGit, lock: RepoLock): LandingGit {
  return {
    fetchTarget: (repoPath, targetBranch) => lock.run(repoPath, () => git.fetchTarget(repoPath, targetBranch)),
    commitAll: (worktreePath, message, baseCommit) => lock.run(worktreePath, () => git.commitAll(worktreePath, message, baseCommit)),
    pushBranch: (worktreePath, branch) => lock.run(worktreePath, () => git.pushBranch(worktreePath, branch)),
    createPullRequest: (repoPath, input) => lock.run(repoPath, () => git.createPullRequest(repoPath, input)),
    createIssue: (repoPath, title, body) => git.createIssue(repoPath, title, body),
    enableAutoMerge: (repoPath, prUrl, method) => git.enableAutoMerge(repoPath, prUrl, method),
    pullRequestState: (repoPath, prUrl) => git.pullRequestState(repoPath, prUrl),
    pullRequestDetails: (repoPath, prUrl) => git.pullRequestDetails(repoPath, prUrl),
    ...(git.pullRequestHead ? { pullRequestHead: (repoPath: string, prUrl: string) => git.pullRequestHead?.(repoPath, prUrl) ?? Promise.resolve(null) } : {}),
    ...(git.pullRequestBase ? { pullRequestBase: git.pullRequestBase.bind(git) } : {}),
    ...(git.pullRequestFacts ? { pullRequestFacts: git.pullRequestFacts.bind(git) } : {}),
    ensureRemoteBranch: (repoPath, branch, fromBranch) => lock.run(repoPath, () => git.ensureRemoteBranch(repoPath, branch, fromBranch)),
    mergeIntoBranch: (worktreePath, branch, message) => lock.run(worktreePath, () => git.mergeIntoBranch(worktreePath, branch, message)),
    mergeForResolution: (worktreePath, branch, message) => lock.run(worktreePath, () => git.mergeForResolution(worktreePath, branch, message)),
    mergeOntoNewBase: (worktreePath, move) => lock.run(worktreePath, () => git.mergeOntoNewBase(worktreePath, move)),
    abortMerge: (worktreePath) => lock.run(worktreePath, () => git.abortMerge(worktreePath)),
    setPullRequestBase: (repoPath, prUrl, base) => git.setPullRequestBase(repoPath, prUrl, base),
    mergeCommitOf: (repoPath, prUrl) => git.mergeCommitOf(repoPath, prUrl),
  };
}
