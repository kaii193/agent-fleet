import type { PullRequestBaseUpdate, TaskClosureReference } from "@agent-fleet/shared";
import { runGit } from "./git.ts";
import { isAncestor, type LandingGit } from "./task-landing.ts";

export interface BaseUpdateRequest {
  projectId: string;
  url: string;
  number: number;
  baseRef: string;
  headRef: string;
  headSha: string;
  // Where the fix was made, as the person who closed the fix task said.
  fixedIn: TaskClosureReference;
}

export type BaseUpdateResult = Pick<PullRequestBaseUpdate, "outcome" | "detail" | "head">;

export interface BaseUpdateTools {
  repoPath: string;
  landingGit: Pick<LandingGit, "fetchTarget" | "mergeCommitOf" | "mergeForResolution" | "abortMerge" | "pushBranch">;
  withWorktree: <Result>(name: string, ref: string, work: (worktreePath: string) => Promise<Result>) => Promise<Result>;
}

async function commitOf(reference: string, path: string): Promise<string> {
  return (await runGit(["rev-parse", reference], path)).trim();
}

// Merges the base branch into a pull request whose problem was fixed on that base by other work, and
// pushes it without force: a push GitHub refuses means someone else pushed first, and is tried again.
export async function updateFromBase(request: BaseUpdateRequest, { repoPath, landingGit, withWorktree }: BaseUpdateTools): Promise<BaseUpdateResult> {
  const { baseRef, headRef, headSha, fixedIn } = request;
  const unchanged = (outcome: BaseUpdateResult["outcome"], detail: string | null = null): BaseUpdateResult => ({ outcome, detail, head: headSha });
  const base = await landingGit.fetchTarget(repoPath, baseRef);
  const fix = fixedIn.kind === "commit" ? fixedIn.commit : await landingGit.mergeCommitOf(repoPath, fixedIn.url);
  if (!fix || !(await isAncestor(repoPath, fix, base))) return unchanged("not-on-base");
  const branch = await landingGit.fetchTarget(repoPath, headRef);
  return withWorktree(`base-update-${request.number}`, branch, async (worktreePath) => {
    if ((await commitOf("HEAD", worktreePath)) !== headSha) return unchanged("failed", `nhánh ${headRef} vừa có commit khác`);
    if (await isAncestor(worktreePath, base, "HEAD")) return unchanged("already-in");
    const conflicted = await landingGit.mergeForResolution(worktreePath, baseRef, `Merge ${baseRef} into the pull request branch, which holds the fix`);
    if (conflicted.length > 0) {
      await landingGit.abortMerge(worktreePath);
      return unchanged("conflict", conflicted.join(", "));
    }
    await landingGit.pushBranch(worktreePath, headRef);
    return { outcome: "pushed", detail: null, head: await commitOf("HEAD", worktreePath) };
  });
}
