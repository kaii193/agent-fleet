import { describeClosureReference, isDoneElsewhere, type Run, type Task, type TaskClosureReference, type TaskLanding, type TaskStack } from "@agent-fleet/shared";
import { runGit } from "./git.ts";
import { mergedWorkToCheck, WAITING_STAGES, type DependencyContext, type MergedWorkQuestion } from "./dependency-gate.ts";
import { isAncestor, isMerging, LandingError, type LandingGit, type PullRequestState } from "./task-landing.ts";

const RESTING_STAGES: ReadonlySet<Task["stage"]> = new Set(["backlog", "on-hold", "awaiting-approval", "done", "failed"]);
const ENDED_STAGES: ReadonlySet<Task["stage"]> = new Set(["rejected", "not-needed"]);
const FINISHED_STAGES: ReadonlySet<Task["stage"]> = new Set(["done", "failed", "rejected", "not-needed"]);

export interface MissingWork {
  targetBranch: string;
  mergedInto: string | null;
  isEarlierMerged: boolean;
}

export type StackStanding = { kind: "open" } | { kind: "closed"; missingWork: MissingWork | null } | { kind: "not-ready" } | { kind: "landed"; branch: string; commit: string; landed: string; next: TaskStack | null };

export interface StackKeeperHost {
  listTasks(): Task[];
  findTask(taskId: string): Task | undefined;
  repoPathOf(projectId: string): string;
  targetBranchOf(task: Task): string;
  homeDevRunOf(task: Task): Run | undefined;
  hasActiveRun(taskId: string): boolean;
  setRunBase(runId: string, commit: string): void;
  setStack(taskId: string, stack: TaskStack | null): Promise<void>;
  recordMove(taskId: string, move: { stack: TaskStack | null; url: string; pushedHead: string | null }): Promise<void>;
  stopForClosedBase(taskId: string, missingWork: MissingWork | null): Promise<void>;
  createMoveFixTask(task: Task, landing: OpenLanding, move: { branch: string; previousHead: string; conflicted: string[] }): Promise<void>;
  turnOnAutoMerge(taskId: string): Promise<void>;
  withWorktree<Result>(projectId: string, name: string, ref: string, work: (worktreePath: string) => Promise<Result>): Promise<Result>;
  reportError(message: string, error: unknown): void;
}

export type OpenLanding = TaskLanding & { prUrl: string };

type LandedStanding = Extract<StackStanding, { kind: "landed" }>;
export type ClosedStanding = Extract<StackStanding, { kind: "closed" }>;

export function closedBaseReason(prUrl: string, earlierTitle: string | null, ownClosedUrl: string | null): string {
  const earlier = earlierTitle ? ` của task "${earlierTitle}"` : "";
  const ownPullRequest = ownClosedUrl ? ` Pull request ${ownClosedUrl} của task này cũng đã đóng, nên hãy mở lại cả nó trước khi bấm Resume.` : "";
  return [
    `Pull request ${prUrl}${earlier} đã bị đóng mà không merge, trong khi task này làm tiếp trên code của pull request đó. Task này đang dừng và không được merge. Chọn một cách:`,
    `1) Mở lại pull request ${prUrl} trên GitHub rồi bấm Resume ở task này.${ownPullRequest}`,
    `2) Nếu phần việc của task trước đã vào nhánh đích bằng cách khác, đánh dấu task trước là "Đã xong ở nơi khác" rồi bấm Resume ở task này.`,
    "3) Nếu không cần task này nữa, bỏ task này và đóng pull request của nó.",
  ].join("\n");
}

function repositoryLinkOf(pullRequestUrl: string): string {
  return pullRequestUrl.replace(/\/\d+\/?$/, "").toLowerCase();
}

export function pullRequestInAnotherRepository(earlier: Task | undefined, stack: TaskStack): string | null {
  if (!earlier || !isDoneElsewhere(earlier)) return null;
  const reference = earlier.closure?.reference;
  if (reference?.kind !== "pull-request") return null;
  return repositoryLinkOf(reference.url) === repositoryLinkOf(stack.prUrl) ? null : reference.url;
}

export function doneInAnotherRepositoryReason({ closedUrl, earlierTitle, doneUrl, ownOpenUrl, ownClosedUrl }: { closedUrl: string; earlierTitle: string; doneUrl: string; ownOpenUrl: string | null; ownClosedUrl: string | null }): string {
  const ownPullRequest = ownClosedUrl ? ` Pull request ${ownClosedUrl} của task này cũng đã đóng, nên hãy mở lại cả nó trước khi bấm Resume.` : "";
  const withoutEarlier = ownOpenUrl
    ? `2) Nếu pull request ${ownOpenUrl} của task này vẫn dùng được: trên GitHub, đổi nhánh đích của nó sang nhánh đích của repository này, xem lại vì nó chứa cả code của task trước, merge nó, rồi đánh dấu task này là "Đã xong ở nơi khác" bằng chính pull request đó.`
    : "2) Nếu task này không cần code của task trước, bỏ task này và tạo lại; task mới bắt đầu từ nhánh đích.";
  return [
    `Pull request ${closedUrl} của task "${earlierTitle}" đã bị đóng mà không merge, trong khi task này làm tiếp trên code của pull request đó. Task trước được đánh dấu xong bằng ${doneUrl}, là pull request ở repository khác, nên phần việc đó không nằm trong nhánh đích của repository này. Task này đang dừng và không được merge. Chọn một cách:`,
    `1) Mở lại pull request ${closedUrl} trên GitHub rồi bấm Resume ở task này.${ownPullRequest}`,
    withoutEarlier,
    "3) Nếu không cần task này nữa, bỏ task này và đóng pull request của nó.",
  ].join("\n");
}

export function workNotOnTargetReason({ earlierUrl, earlierTitle, reference, missingWork, ownClosedUrl }: { earlierUrl: string; earlierTitle: string; reference: TaskClosureReference; missingWork: MissingWork; ownClosedUrl: string | null }): string {
  const { targetBranch, mergedInto, isEarlierMerged } = missingWork;
  const mergedElsewhere = mergedInto && mergedInto !== targetBranch ? `, đã merge vào nhánh "${mergedInto}"` : "";
  const ownPullRequest = ownClosedUrl ? ` Pull request ${ownClosedUrl} của task này cũng đã đóng, nên hãy mở lại cả nó trước khi bấm Resume.` : "";
  const ending = isEarlierMerged ? "đã merge, nhưng không vào nhánh đích" : "đã bị đóng mà không merge";
  const choices = [
    `Khi phần việc đó đã có trên "${targetBranch}", bấm "Sửa nơi đã xong" ở task "${earlierTitle}" và nhập commit hoặc pull request nằm trên "${targetBranch}" (nếu đã squash merge thì nhập commit squash), rồi bấm Resume ở task này.${ownPullRequest}`,
    ...(isEarlierMerged ? [] : [`Mở lại pull request ${earlierUrl} trên GitHub rồi bấm Resume ở task này.${ownPullRequest}`]),
    "Nếu không cần task này nữa, bỏ task này và đóng pull request của nó.",
  ];
  return [
    `Pull request ${earlierUrl} của task "${earlierTitle}" ${ending}, trong khi task này làm tiếp trên code của pull request đó. Task trước được đánh dấu xong bằng ${describeClosureReference(reference)}${mergedElsewhere}, nhưng phần việc đó không nằm trên nhánh đích "${targetBranch}". Task này đang dừng và không được merge. Chọn một cách:`,
    ...choices.map((choice, index) => `${index + 1}) ${choice}`),
  ].join("\n");
}

function mergedWorkKey(base: TaskStack, earlier: Task): string {
  const reference = earlier.closure ? describeClosureReference(earlier.closure.reference) : "its own pull request";
  return `${base.prUrl} ${earlier.id} ${reference}`;
}

function messageFor(branch: string): string {
  return `Merge ${branch} into the work built on an earlier pull request`;
}

function openHomeLandingOf(task: Task): OpenLanding | null {
  const landing = task.landings.find((candidate) => candidate.projectId === task.homeProjectId && candidate.prUrl !== null && candidate.state === "open");
  return landing?.prUrl ? { ...landing, prUrl: landing.prUrl } : null;
}

async function assertConflictsResolved(worktreePath: string): Promise<void> {
  if (!(await isMerging(worktreePath))) return;
  const files = (await runGit(["-c", "core.quotepath=off", "diff", "--name-only", "--diff-filter=d", "HEAD"], worktreePath)).split("\n").map((line) => line.trim()).filter(Boolean);
  if (files.length === 0) return;
  const unresolved = await runGit(["grep", "-lE", "^(<<<<<<<|>>>>>>>) ", "--", ...files], worktreePath).then((output) => output.trim().split("\n").filter(Boolean), () => []);
  if (unresolved.length > 0) throw new LandingError(`Conflict markers are still in: ${unresolved.join(", ")}`);
}

export class StackKeeper {
  private readonly host: StackKeeperHost;
  private readonly git: LandingGit;
  private readonly provenMergedWork = new Set<string>();

  constructor(host: StackKeeperHost, git: LandingGit) {
    this.host = host;
    this.git = git;
  }

  holdsMergedWork(base: TaskStack, earlier: Task): boolean {
    return this.provenMergedWork.has(mergedWorkKey(base, earlier));
  }

  async checkMergedWork(context: DependencyContext): Promise<void> {
    const tasks = this.host.listTasks();
    const tasksById = new Map(tasks.map((task) => [task.id, task]));
    for (const task of tasks.filter((candidate) => WAITING_STAGES.has(candidate.stage))) {
      for (const question of mergedWorkToCheck(task, tasksById, context)) await this.proveMergedWork(task.homeProjectId, question);
    }
  }

  private async proveMergedWork(projectId: string, { base, earlier }: MergedWorkQuestion): Promise<void> {
    if (this.holdsMergedWork(base, earlier)) return;
    const repoPath = this.host.repoPathOf(projectId);
    try {
      const merged = await this.mergedCommitOf(earlier, projectId, repoPath);
      if (!merged) return;
      await this.git.fetchTarget(repoPath, base.branch);
      if (await isAncestor(repoPath, merged, `origin/${base.branch}`)) this.provenMergedWork.add(mergedWorkKey(base, earlier));
    } catch (error) {
      this.host.reportError(`Could not tell whether ${base.prUrl} holds the merged work of task ${earlier.id}; the task that needs both keeps waiting`, error);
    }
  }

  private async mergedCommitOf(earlier: Task, projectId: string, repoPath: string): Promise<string | null> {
    if (isDoneElsewhere(earlier)) return this.commitDoneElsewhere(earlier, repoPath);
    const url = earlier.landings.find((landing) => landing.projectId === projectId && landing.state === "merged")?.prUrl;
    return url ? this.git.mergeCommitOf(repoPath, url) : null;
  }

  async standingOf(task: Task, states: Map<string, Promise<PullRequestState>> = new Map()): Promise<StackStanding> {
    const { stack } = task;
    if (!stack) return { kind: "open" };
    const repoPath = this.host.repoPathOf(task.homeProjectId);
    const earlier = this.host.findTask(stack.taskId);
    const doneElsewhere = earlier && isDoneElsewhere(earlier) ? earlier : null;
    if (doneElsewhere) {
      const standing = await this.landedStanding(task, repoPath, await this.commitDoneElsewhere(doneElsewhere, repoPath), null);
      if (standing.kind === "landed") return standing;
    }
    const reading = states.get(stack.prUrl) ?? this.git.pullRequestState(repoPath, stack.prUrl);
    states.set(stack.prUrl, reading);
    const state = await reading;
    if (state === "OPEN") return { kind: "open" };
    if (state === "CLOSED") return { kind: "closed", missingWork: doneElsewhere && (await this.missingWorkOf(task, stack, doneElsewhere, false)) };
    const landed = await this.git.mergeCommitOf(repoPath, stack.prUrl);
    const standing = await this.landedStanding(task, repoPath, landed, earlier?.stack ?? null);
    if (standing.kind === "landed" || !landed || !doneElsewhere) return standing;
    return { kind: "closed", missingWork: await this.missingWorkOf(task, stack, doneElsewhere, true) };
  }

  private async missingWorkOf(task: Task, stack: TaskStack, earlier: Task, isEarlierMerged: boolean): Promise<MissingWork> {
    return { targetBranch: this.host.targetBranchOf(task), mergedInto: await this.branchMergedInto(task, stack, earlier), isEarlierMerged };
  }

  private async branchMergedInto(task: Task, stack: TaskStack, earlier: Task): Promise<string | null> {
    const reference = earlier.closure?.reference;
    if (reference?.kind !== "pull-request" || pullRequestInAnotherRepository(earlier, stack)) return null;
    try {
      return (await this.git.pullRequestBase?.(this.host.repoPathOf(task.homeProjectId), reference.url)) ?? null;
    } catch (error) {
      this.host.reportError(`Could not read the branch ${reference.url} was merged into; the reason names only the target branch`, error);
      return null;
    }
  }

  private async commitDoneElsewhere(earlier: Task, repoPath: string): Promise<string | null> {
    const reference = earlier.closure?.reference;
    if (!reference) return null;
    return reference.kind === "commit" ? reference.commit : this.git.mergeCommitOf(repoPath, reference.url);
  }

  private async landedStanding(task: Task, repoPath: string, landed: string | null, next: TaskStack | null): Promise<StackStanding> {
    if (!landed) return { kind: "not-ready" };
    const target = this.host.targetBranchOf(task);
    await this.git.fetchTarget(repoPath, target);
    if (await isAncestor(repoPath, landed, `origin/${target}`)) return { kind: "landed", branch: target, commit: await this.commitOf(repoPath, target), landed, next: null };
    if (!next) return { kind: "not-ready" };
    await this.git.fetchTarget(repoPath, next.branch).catch((error: unknown) => this.host.reportError(`Could not fetch ${next.branch}; using the copy already here`, error));
    if (!(await isAncestor(repoPath, landed, `origin/${next.branch}`))) return { kind: "not-ready" };
    const commit = await this.commitOf(repoPath, next.branch);
    return { kind: "landed", branch: next.branch, commit, landed, next: { ...next, head: commit } };
  }

  private async commitOf(repoPath: string, branch: string): Promise<string> {
    return (await runGit(["rev-parse", `origin/${branch}`], repoPath)).trim();
  }

  async updateBeforeLanding(taskId: string, commitTitle: string): Promise<ClosedStanding | null> {
    for (;;) {
      const task = this.host.findTask(taskId);
      if (!task?.stack || task.fixesPullRequest) return null;
      const standing = await this.standingOf(task);
      if (standing.kind === "closed") return standing;
      const run = this.host.homeDevRunOf(task);
      if (run?.worktreePath && run.baseCommit) {
        await assertConflictsResolved(run.worktreePath);
        await this.git.commitAll(run.worktreePath, commitTitle, run.baseCommit);
      }
      const conflicted = run?.worktreePath ? await this.bringUpToDate(task, task.stack, standing, run.id, run.worktreePath) : [];
      if (run?.worktreePath && conflicted.length > 0) {
        await this.git.abortMerge(run.worktreePath);
        throw new LandingError(`The work conflicts with ${standing.kind === "landed" ? standing.branch : `the newer commits of ${task.stack.prUrl}`} in: ${conflicted.join(", ")}`);
      }
      if (standing.kind !== "landed") return null;
      await this.host.setStack(taskId, standing.next);
    }
  }

  async prepareResolution(taskId: string, commitTitle: string): Promise<string[]> {
    const task = this.host.findTask(taskId);
    const run = task && this.host.homeDevRunOf(task);
    if (!task?.stack || !run?.worktreePath || !run.baseCommit) return [];
    const standing = await this.standingOf(task);
    await this.git.commitAll(run.worktreePath, commitTitle, run.baseCommit);
    return this.bringUpToDate(task, task.stack, standing, run.id, run.worktreePath);
  }

  private async bringUpToDate(task: Task, stack: TaskStack, standing: StackStanding, runId: string, worktreePath: string): Promise<string[]> {
    if (standing.kind === "landed") return this.moveWorktree(stack, standing, runId, worktreePath);
    if (standing.kind !== "open") return [];
    const conflicted = await this.git.mergeForResolution(worktreePath, stack.branch, messageFor(stack.branch));
    const head = await this.commitOf(this.host.repoPathOf(task.homeProjectId), stack.branch);
    if (conflicted.length > 0) return conflicted;
    this.host.setRunBase(runId, head);
    if (head !== stack.head) await this.host.setStack(task.id, { ...stack, head });
    return [];
  }

  private async moveWorktree(stack: TaskStack, standing: LandedStanding, runId: string, worktreePath: string): Promise<string[]> {
    if (await isAncestor(worktreePath, standing.landed, "HEAD")) {
      this.host.setRunBase(runId, (await runGit(["merge-base", "HEAD", standing.commit], worktreePath)).trim());
      return [];
    }
    const { conflicted } = await this.git.mergeOntoNewBase(worktreePath, { commit: standing.commit, previousBranch: stack.branch, previousHead: stack.head, message: messageFor(standing.branch) });
    if (conflicted.length === 0) this.host.setRunBase(runId, standing.commit);
    return conflicted;
  }

  async follow(): Promise<void> {
    const states = new Map<string, Promise<PullRequestState>>();
    for (const { id } of this.host.listTasks().filter((task) => task.stack && !task.stack.closedAt && !ENDED_STAGES.has(task.stage))) {
      const task = this.host.findTask(id);
      if (!task?.stack) continue;
      try {
        await this.followOne(task, task.stack, states);
      } catch (error) {
        this.host.reportError(`Could not bring task ${id} up to date with ${task.stack.prUrl}; its pull request stays on hold and this is tried again`, error);
      }
    }
  }

  private async followOne(task: Task, stack: TaskStack, states: Map<string, Promise<PullRequestState>>): Promise<void> {
    const standing = await this.standingOf(task, states);
    if (standing.kind === "closed") {
      if (RESTING_STAGES.has(task.stage) || this.host.hasActiveRun(task.id)) await this.host.stopForClosedBase(task.id, standing.missingWork);
      return;
    }
    if (standing.kind !== "landed") return;
    const landing = openHomeLandingOf(task);
    if (landing) {
      await this.movePullRequest(task, stack, standing, landing);
      return;
    }
    const isDependedOn = this.host.listTasks().some((other) => other.stack?.taskId === task.id);
    if (task.stage !== "done" || isDependedOn) return;
    await this.host.setStack(task.id, standing.next);
    if (!standing.next) await this.host.turnOnAutoMerge(task.id);
  }

  private async movePullRequest(task: Task, stack: TaskStack, standing: LandedStanding, landing: OpenLanding): Promise<void> {
    const repoPath = this.host.repoPathOf(task.homeProjectId);
    await this.git.fetchTarget(repoPath, landing.branch);
    if (await isAncestor(repoPath, standing.landed, `origin/${landing.branch}`)) {
      await this.finishMove(task, standing, landing, null);
      return;
    }
    const isBeingFixed = this.host.listTasks().some((other) => other.fixesPullRequest?.url === landing.prUrl && other.fixesPullRequest.previousHead && other.fixesPullRequest.mergeBase === standing.branch);
    if (isBeingFixed) return;
    const isWorkedOn = this.host.listTasks().some((other) => other.fixesPullRequest?.url === landing.prUrl && !FINISHED_STAGES.has(other.stage));
    if (isWorkedOn) return;
    await this.host.withWorktree(task.homeProjectId, `stack-${task.id}`, `origin/${landing.branch}`, async (worktreePath) => {
      const { conflicted, previous } = await this.git.mergeOntoNewBase(worktreePath, { commit: standing.commit, previousBranch: stack.branch, previousHead: stack.head, message: messageFor(standing.branch) });
      await this.setBase(standing, landing, repoPath);
      if (conflicted.length > 0 && previous) {
        await this.host.createMoveFixTask(task, landing, { branch: standing.branch, previousHead: previous, conflicted });
        return;
      }
      await this.git.pushBranch(worktreePath, landing.branch);
      await this.finishMove(task, standing, landing, (await runGit(["rev-parse", "HEAD"], worktreePath)).trim());
    });
  }

  private async setBase(standing: LandedStanding, landing: OpenLanding, repoPath: string): Promise<void> {
    try {
      await this.git.setPullRequestBase(repoPath, landing.prUrl, standing.branch);
    } catch (error) {
      if (!standing.next) throw error;
      this.host.reportError(`Could not point ${landing.prUrl} at ${standing.branch}; it gets its final base once ${standing.next.prUrl} merges`, error);
    }
  }

  private async finishMove(task: Task, standing: LandedStanding, landing: OpenLanding, pushedHead: string | null): Promise<void> {
    if (pushedHead === null) await this.setBase(standing, landing, this.host.repoPathOf(task.homeProjectId));
    await this.host.recordMove(task.id, { stack: standing.next, url: landing.prUrl, pushedHead });
    if (!standing.next) await this.host.turnOnAutoMerge(task.id);
  }
}
