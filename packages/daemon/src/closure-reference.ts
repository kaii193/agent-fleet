import type { TaskClosureReference } from "@agent-fleet/shared";
import { GitCommandError, runGit } from "./git.ts";
import type { LandingGit } from "./task-landing.ts";

export class ClosureReferenceError extends Error {
  override name = "ClosureReferenceError";
}

export interface ClosureReferenceInput {
  commit?: string | null | undefined;
  pullRequest?: string | null | undefined;
}

export interface ClosureReferenceContext {
  repoPath: string;
  branch: string;
  landingGit: Pick<LandingGit, "fetchTarget" | "pullRequestState">;
}

const COMMIT_PATTERN = /^[0-9a-f]{7,40}$/;
const PULL_REQUEST_PATTERN = /^https:\/\/[^\s/]+\/\S+\/\d+$/;
const NOT_AN_ANCESTOR_EXIT_CODE = 1;

export function parseClosureReference(input: ClosureReferenceInput): TaskClosureReference {
  const commit = input.commit?.trim().toLowerCase() ?? "";
  const pullRequest = input.pullRequest?.trim() ?? "";
  if (!commit && !pullRequest) throw new ClosureReferenceError("Say where the work was done: give exactly one, a commit or a pull request");
  if (commit && pullRequest) throw new ClosureReferenceError("Give exactly one, a commit or a pull request, not both");
  if (pullRequest) {
    if (!PULL_REQUEST_PATTERN.test(pullRequest)) throw new ClosureReferenceError(`"${pullRequest}" is not a full pull request link, such as https://github.com/owner/repository/pull/12`);
    return { kind: "pull-request", url: pullRequest };
  }
  if (!COMMIT_PATTERN.test(commit)) throw new ClosureReferenceError(`"${commit}" is not a commit hash; give 7 to 40 characters of it (0-9, a-f)`);
  return { kind: "commit", commit };
}

async function resolveCommit(commit: string, repoPath: string): Promise<string> {
  const resolved = await runGit(["rev-parse", "--verify", "--quiet", `${commit}^{commit}`], repoPath).then(
    (output) => output.trim(),
    (error: unknown) => {
      if (error instanceof GitCommandError) return "";
      throw error;
    },
  );
  if (!resolved.startsWith(commit)) throw new ClosureReferenceError(`Commit ${commit} is not in this repository, or its hash is too short to name one commit`);
  return resolved;
}

function exitCodeOf(error: GitCommandError): unknown {
  return error.cause instanceof Error && "code" in error.cause ? error.cause.code : null;
}

async function isOnBranch(commit: string, remoteBranch: string, repoPath: string): Promise<boolean> {
  try {
    await runGit(["merge-base", "--is-ancestor", commit, remoteBranch], repoPath);
    return true;
  } catch (error) {
    if (error instanceof GitCommandError && exitCodeOf(error) === NOT_AN_ANCESTOR_EXIT_CODE) return false;
    throw error;
  }
}

async function fetchBranch({ repoPath, branch, landingGit }: ClosureReferenceContext): Promise<string> {
  try {
    return await landingGit.fetchTarget(repoPath, branch);
  } catch (error) {
    throw new ClosureReferenceError(`Could not read the branch ${branch} to check the commit; if the branch was deleted, give the pull request instead. ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

export async function verifyClosureReference(reference: TaskClosureReference, context: ClosureReferenceContext): Promise<TaskClosureReference> {
  if (reference.kind === "pull-request") {
    const state = await context.landingGit.pullRequestState(context.repoPath, reference.url);
    if (state !== "MERGED") throw new ClosureReferenceError(`Pull request ${reference.url} is ${state.toLowerCase()}, not merged`);
    return reference;
  }
  const remoteBranch = await fetchBranch(context);
  const commit = await resolveCommit(reference.commit, context.repoPath);
  if (!(await isOnBranch(commit, remoteBranch, context.repoPath))) throw new ClosureReferenceError(`Commit ${reference.commit} is not on the branch ${context.branch}`);
  return { kind: "commit", commit };
}
