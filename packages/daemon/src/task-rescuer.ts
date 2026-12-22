import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Task, TaskDocuments, WorkerActivity } from "@agent-fleet/shared";
import { z } from "zod";
import { fullGoal, GOAL_CONDITION_LIMIT, goalRoom, keepsEveryThreshold, MAX_DECISION_LENGTH, unprovableEvidenceIn } from "./goal-text.ts";

export { keepsEveryThreshold } from "./goal-text.ts";

const MAX_RESCUES_PER_TASK = 3;
const MAX_ACTIVITY = 200;
const SETTLE_MS = 60_000;
const STATE_VERSION = 4;
const MAX_GOAL_GROWTH = 300;

export type RescueVerdict = "rewrite-proof" | "fix-command" | "decide" | "retry" | "person-part" | "leave";

export interface RescueDecision {
  verdict: RescueVerdict;
  reason: string;
  goal: string | null;
  decision: string | null;
  acceptance?: string[] | null;
  isRefused?: boolean;
}

export interface RescueContext {
  title: string;
  description: string;
  goal: string | null;
  failureReason: string;
  failureKind: string | null;
  diagnosis: string | null;
  review: string | null;
  developerCommands: string[];
  acceptance: string[];
  attempt: number;
  handedToPerson: string | null;
  decisions: string[];
  goalRoom: number;
  feedback: string | null;
  projectRules: string | null;
  checks: string | null;
  developerLog: string | null;
}

export type RescueWriter = (context: RescueContext) => Promise<RescueDecision>;

export interface TaskRescuerHost {
  listTasks(): Task[];
  documentsOf(taskId: string): Promise<TaskDocuments>;
  developerCommandsOf(projectId: string): string[];
  taskGuideOf(projectId: string): Promise<string | null>;
  developerLogOf(taskId: string): Promise<string>;
  rewriteGoal(taskId: string, condition: string): Promise<void>;
  rewriteAcceptance(taskId: string, commands: readonly string[]): Promise<void>;
  addDecision(taskId: string, note: string, reason: string): Promise<void>;
  resume(taskId: string): Promise<void>;
  landUnfinished(taskId: string, reason: string): Promise<boolean>;
  addPersonTodo(taskId: string, todo: string): Promise<void>;
  isActing(): boolean;
  now(): Date;
  reportError(message: string, error: unknown): void;
}

const savedSchema = z.object({
  version: z.number().int().default(1),
  rescues: z.record(z.string(), z.object({ count: z.number().int().min(0), handledStopAt: z.string().nullable() })).default({}),
  activity: z.array(z.object({
    at: z.string(),
    kind: z.enum(["check", "review-started", "review-finished", "merged", "merge-failed", "fix-task-created", "needs-person", "task-rescued", "task-retried", "task-decided"]),
    pullRequest: z.string().nullable(),
    url: z.string().nullable(),
    detail: z.string(),
    runId: z.string().nullable(),
    durationMs: z.number().nullable(),
    costUsd: z.number().nullable(),
  })).default([]),
});

type Rescues = z.infer<typeof savedSchema>["rescues"];


function refuse(reason: string): RescueDecision {
  return { verdict: "retry", reason, goal: null, decision: null, isRefused: true };
}

export class TaskRescuer {
  private readonly host: TaskRescuerHost;
  private readonly writer: RescueWriter;
  private readonly statePath: string;
  private rescues: Rescues = {};
  private activity: WorkerActivity[] = [];
  private lastPolledAt: string | null = null;
  private polling: Promise<void> | null = null;

  constructor(host: TaskRescuerHost, writer: RescueWriter, dataDir: string) {
    this.host = host;
    this.writer = writer;
    this.statePath = join(dataDir, "task-rescues.json");
  }

  async load(): Promise<void> {
    try {
      const saved = savedSchema.parse(JSON.parse(await readFile(this.statePath, "utf8")));
      this.rescues = saved.version < STATE_VERSION ? Object.fromEntries(Object.entries(saved.rescues).map(([taskId, rescue]) => [taskId, { ...rescue, handledStopAt: null }])) : saved.rescues;
      this.activity = saved.activity;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
      throw error;
    }
  }

  listActivity(): WorkerActivity[] {
    return [...this.activity];
  }

  lastCheckedAt(): string | null {
    return this.lastPolledAt;
  }

  isPolling(): boolean {
    return this.polling !== null;
  }

  poll(): Promise<void> {
    this.polling ??= this.pollOnce().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async pollOnce(): Promise<void> {
    const stopped = this.host.listTasks().filter((task) => this.isStoppedOnItsOwn(task));
    for (const task of stopped.filter((task) => this.hasUsedEveryRescue(task))) await this.handOver(task);
    const candidates = stopped.filter((task) => this.isCandidate(task));
    for (const task of candidates) await this.rescue(task);
    this.lastPolledAt = this.host.now().toISOString();
    this.record({ kind: "check", subject: null, detail: candidates.length > 0 ? `${candidates.length} stopped task(s) looked at: ${candidates.map((task) => `${task.id.slice(0, 8)} ${task.title}`).join(" · ")}` : "No stopped task to rescue" });
    await this.save();
  }

  private isStoppedOnItsOwn(task: Task): boolean {
    // A task stopped early for a person, or waiting to be tried again on its own (blocked,
    // environment, permission), is left alone; the rescuer may still take any other stop.
    if (task.stage !== "failed" || task.steps.length === 0 || task.isStoppedByPerson || (task.stopKind !== null && (task.needsPerson !== null || task.isRetryable))) return false;
    if (this.rescues[task.id]?.handledStopAt === task.updatedAt) return false;
    return this.host.now().getTime() - Date.parse(task.updatedAt) >= SETTLE_MS;
  }

  private hasUsedEveryRescue(task: Task): boolean {
    return (this.rescues[task.id]?.count ?? 0) >= MAX_RESCUES_PER_TASK;
  }

  private isCandidate(task: Task): boolean {
    return !this.hasUsedEveryRescue(task);
  }

  private async handOver(task: Task): Promise<void> {
    const reason = `Task Rescue Worker đã cứu task này ${MAX_RESCUES_PER_TASK} lần mà vẫn dừng.`;
    const isOpened = this.host.isActing() ? await this.host.landUnfinished(task.id, reason) : false;
    const outcome = isOpened ? "Opened the work done so far as a pull request, with what is left listed for the person merging" : this.host.isActing() ? "No work to open; left it stopped" : "Would open the work done so far as a pull request";
    this.record({ kind: "needs-person", subject: `${task.id.slice(0, 8)} ${task.title}`, detail: `${outcome}: ${reason}` });
    const previous = this.rescues[task.id] ?? { count: MAX_RESCUES_PER_TASK, handledStopAt: null };
    this.rescues[task.id] = { ...previous, handledStopAt: this.host.listTasks().find((candidate) => candidate.id === task.id)?.updatedAt ?? task.updatedAt };
  }

  private async rescue(task: Task): Promise<void> {
    const previous = this.rescues[task.id] ?? { count: 0, handledStopAt: null };
    const subject = `${task.id.slice(0, 8)} ${task.title}`;
    try {
      const documents = await this.host.documentsOf(task.id);
      const context: RescueContext = {
        title: task.title,
        description: task.description,
        goal: task.goal?.condition ?? null,
        failureReason: task.failureReason ?? "",
        failureKind: task.failureKind,
        diagnosis: documents.diagnosis?.content ?? null,
        review: documents.review?.content ?? null,
        developerCommands: this.host.developerCommandsOf(task.homeProjectId),
        acceptance: task.acceptance,
        attempt: previous.count + 1,
        handedToPerson: task.needsPerson,
        decisions: task.decisions.map((decision) => decision.note),
        goalRoom: goalRoom(task.goal?.condition ?? null, task.decisions),
        feedback: null,
        projectRules: await this.host.taskGuideOf(task.homeProjectId),
        checks: documents.verification?.content ?? documents.checks?.content ?? null,
        developerLog: await this.host.developerLogOf(task.id),
      };
      const first = await this.writer(context);
      const firstChecked = this.guard(task, first);
      const isRefused = firstChecked.isRefused === true;
      const checked = isRefused ? this.guard(task, await this.writer({ ...context, feedback: `Your answer ${JSON.stringify(first)} was refused: ${firstChecked.reason}` })) : firstChecked;
      await this.apply(task, checked, subject);
      const acted = this.host.isActing() && checked.verdict !== "leave";
      this.rescues[task.id] = { count: previous.count + (acted ? 1 : 0), handledStopAt: this.host.listTasks().find((candidate) => candidate.id === task.id)?.updatedAt ?? task.updatedAt };
    } catch (error) {
      this.host.reportError(`The Task Rescue Worker could not handle task ${task.id}`, error);
      this.rescues[task.id] = { ...previous, handledStopAt: task.updatedAt };
    }
  }

  private guard(task: Task, decision: RescueDecision): RescueDecision {
    if (decision.verdict === "decide") return this.guardDecision(task, decision);
    if (decision.verdict === "fix-command") {
      const commands = (decision.acceptance ?? []).map((command) => command.trim()).filter(Boolean);
      if (commands.length === 0) return refuse(`Worker muốn sửa lệnh nghiệm thu nhưng không đưa lệnh mới: ${decision.reason}`);
      if (commands.length > task.acceptance.length + 1) return refuse(`Worker thêm quá nhiều lệnh nghiệm thu mới, tức là thêm yêu cầu, nên worker không tự sửa: ${decision.reason}`);
      return { ...decision, acceptance: commands };
    }
    if (decision.verdict !== "rewrite-proof") return decision;
    if (!task.goal || !decision.goal?.trim()) return refuse(`Worker muốn sửa cách chứng minh nhưng không đưa ra goal mới: ${decision.reason}`);
    if (!keepsEveryThreshold(task.goal.condition, decision.goal)) return refuse(`Goal mới làm mất một ngưỡng hoặc con số của goal cũ, nên worker không tự sửa. Lý do worker muốn sửa: ${decision.reason}`);
    if (fullGoal(decision.goal, task.decisions).length > GOAL_CONDITION_LIMIT) return refuse(`Goal mới worker viết dài quá giới hạn ${GOAL_CONDITION_LIMIT} ký tự của /goal, nên worker không tự sửa. Lý do worker muốn sửa: ${decision.reason}`);
    const problem = this.goalProblem(task.goal.condition, decision.goal);
    if (problem) return refuse(`${problem} Lý do worker muốn sửa: ${decision.reason}`);
    return decision;
  }

  private goalProblem(before: string, after: string): string | null {
    if (after.trim().length > Math.max(before.trim().length, 0) + MAX_GOAL_GROWTH) return `Goal mới dài hơn goal cũ quá ${MAX_GOAL_GROWTH} ký tự, tức là worker đã thêm yêu cầu, nên worker không tự sửa.`;
    const unprovable = unprovableEvidenceIn(after);
    return unprovable.length > 0 ? `Goal mới vẫn đòi thứ dev không tạo được: ${unprovable.join("; ")}.` : null;
  }

  private guardDecision(task: Task, decision: RescueDecision): RescueDecision {
    const note = decision.decision?.trim() ?? "";
    if (!note) return refuse(`Worker muốn tự quyết nhưng không ghi quyết định: ${decision.reason}`);
    if (note.length > MAX_DECISION_LENGTH) return refuse(`Quyết định worker viết dài quá ${MAX_DECISION_LENGTH} ký tự, nên worker không tự quyết. Lý do: ${decision.reason}`);
    if (!keepsEveryThreshold(note, `${task.description}\n${task.goal?.condition ?? ""}`)) return refuse(`Quyết định của worker đưa vào một ngưỡng hoặc con số mới mà task không có, nên worker không tự quyết. Worker đề xuất: ${note}`);
    const goal = decision.goal?.trim() || null;
    if (goal && !task.goal) return refuse(`Worker muốn viết lại goal nhưng task không có goal. Worker đề xuất: ${note}`);
    if (goal && task.goal && !keepsEveryThreshold(task.goal.condition, goal)) return refuse(`Goal worker viết lại cùng quyết định làm mất một ngưỡng hoặc con số, nên worker không tự quyết. Worker đề xuất: ${note}`);
    const decisions = [...task.decisions, { by: "rescue-worker" as const, note, reason: decision.reason, at: this.host.now().toISOString() }];
    const goalIssue = goal && task.goal ? this.goalProblem(task.goal.condition, goal) : null;
    if (goalIssue) return refuse(`${goalIssue} Worker đề xuất: ${note}`);
    const condition = goal ?? task.goal?.condition ?? null;
    if (condition && fullGoal(condition, decisions).length > GOAL_CONDITION_LIMIT) return refuse(`Thêm quyết định này thì goal dài quá giới hạn ${GOAL_CONDITION_LIMIT} ký tự của /goal, nên worker không tự quyết. Worker đề xuất: ${note}`);
    return { ...decision, goal, decision: note };
  }

  private async apply(task: Task, decision: RescueDecision, subject: string): Promise<void> {
    const isActing = this.host.isActing();
    const would = isActing ? "" : "Would ";
    if (decision.verdict === "leave") {
      this.record({ kind: "check", subject, detail: `Left as it is: ${decision.reason}` });
      return;
    }
    if (decision.verdict === "person-part") {
      const todo = decision.decision?.trim() || decision.reason;
      if (isActing) {
        await this.host.addPersonTodo(task.id, todo);
        await this.host.addDecision(task.id, `Leave this to the person merging and list it under Cần người làm; do not try it again: ${todo}`.slice(0, MAX_DECISION_LENGTH), decision.reason).catch((error: unknown) => this.host.reportError(`Could not record the person-only part of task ${task.id} as a decision`, error));
        await this.host.resume(task.id);
      }
      this.record({ kind: "task-decided", subject, detail: `${would}${isActing ? "Listed for the person merging and resumed the rest" : "list for the person merging and resume the rest"}: ${decision.reason}\nFor the person: ${todo}` });
      return;
    }
    if (decision.verdict === "fix-command" && decision.acceptance) {
      if (isActing) {
        await this.host.rewriteAcceptance(task.id, decision.acceptance);
        await this.host.resume(task.id);
      }
      this.record({ kind: "task-rescued", subject, detail: `${would}${isActing ? "Replaced the broken acceptance command and resumed" : "replace the broken acceptance command and resume"}: ${decision.reason}\nCommands: ${decision.acceptance.join(" | ")}` });
      return;
    }
    if (decision.verdict === "rewrite-proof" && decision.goal) {
      if (isActing) {
        await this.host.rewriteGoal(task.id, decision.goal);
        await this.host.resume(task.id);
      }
      this.record({ kind: "task-rescued", subject, detail: `${would}${isActing ? "Rewrote" : "rewrite"} how the goal is proven and ${isActing ? "resumed" : "resume"}: ${decision.reason}\nNew goal: ${decision.goal}` });
      return;
    }
    if (decision.verdict === "decide" && decision.decision) {
      if (isActing) {
        if (decision.goal) await this.host.rewriteGoal(task.id, decision.goal);
        await this.host.addDecision(task.id, decision.decision, decision.reason);
        await this.host.resume(task.id);
      }
      this.record({ kind: "task-decided", subject, detail: `${would}${isActing ? "Decided and resumed" : "decide and resume"}: ${decision.reason}\nDecision: ${decision.decision}${decision.goal ? `\nNew goal: ${decision.goal}` : ""}` });
      return;
    }
    if (isActing) await this.host.resume(task.id);
    this.record({ kind: "task-retried", subject, detail: `${would}${isActing ? "Resumed" : "resume"} as it is${decision.isRefused ? " (its proposal was refused)" : ""}: ${decision.reason}` });
  }

  private record(entry: { kind: WorkerActivity["kind"]; subject: string | null; detail: string }): void {
    const activity: WorkerActivity = { at: this.host.now().toISOString(), kind: entry.kind, pullRequest: entry.subject, url: null, detail: entry.detail, runId: null, durationMs: null, costUsd: null };
    this.activity = [activity, ...this.activity].slice(0, MAX_ACTIVITY);
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.statePath), { recursive: true });
    await writeFile(this.statePath, `${JSON.stringify({ version: STATE_VERSION, rescues: this.rescues, activity: this.activity }, null, 2)}\n`, "utf8");
  }
}
