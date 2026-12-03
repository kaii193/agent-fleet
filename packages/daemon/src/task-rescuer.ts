import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Task, TaskDocuments, WorkerActivity } from "@agent-fleet/shared";
import { z } from "zod";

const MAX_RESCUES_PER_TASK = 2;
const MAX_ACTIVITY = 200;
const SETTLE_MS = 60_000;
const THRESHOLD_PATTERN = /\d+(?:[.,]\d+)?\s*%|\d+\s*\/\s*\d+|(?:at least|at most|no more than|more than|less than|fewer than|under|over|>=|<=|≥|≤|>|<)\s*\d+(?:[.,]\d+)?/gi;

export type RescueVerdict = "rewrite-proof" | "retry" | "needs-person" | "leave";

export interface RescueDecision {
  verdict: RescueVerdict;
  reason: string;
  goal: string | null;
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
  attempt: number;
}

export type RescueWriter = (context: RescueContext) => Promise<RescueDecision>;

export interface TaskRescuerHost {
  listTasks(): Task[];
  documentsOf(taskId: string): Promise<TaskDocuments>;
  developerCommandsOf(projectId: string): string[];
  rewriteGoal(taskId: string, condition: string): Promise<void>;
  resume(taskId: string): Promise<void>;
  markNeedsPerson(taskId: string, action: string): Promise<void>;
  isActing(): boolean;
  now(): Date;
  reportError(message: string, error: unknown): void;
}

const savedSchema = z.object({
  rescues: z.record(z.string(), z.object({ count: z.number().int().min(0), handledStopAt: z.string().nullable() })).default({}),
  activity: z.array(z.object({
    at: z.string(),
    kind: z.enum(["check", "review-started", "review-finished", "merged", "merge-failed", "fix-task-created", "needs-person", "task-rescued", "task-retried"]),
    pullRequest: z.string().nullable(),
    url: z.string().nullable(),
    detail: z.string(),
    runId: z.string().nullable(),
    durationMs: z.number().nullable(),
    costUsd: z.number().nullable(),
  })).default([]),
});

type Rescues = z.infer<typeof savedSchema>["rescues"];

function thresholdsIn(text: string): string[] {
  return (text.match(THRESHOLD_PATTERN) ?? []).map((threshold) => threshold.toLowerCase().replace(/\s+/g, ""));
}

export function keepsEveryThreshold(before: string, after: string): boolean {
  const kept = new Set(thresholdsIn(after));
  return thresholdsIn(before).every((threshold) => kept.has(threshold));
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
      this.rescues = saved.rescues;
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
    if (task.stage !== "failed" || task.steps.length === 0 || task.isStoppedByPerson || task.needsPerson) return false;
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
    const reason = `Task Rescue Worker đã cứu task này ${MAX_RESCUES_PER_TASK} lần mà vẫn dừng; cần người xem lý do dừng và quyết định.`;
    if (this.host.isActing()) await this.host.markNeedsPerson(task.id, reason);
    this.record({ kind: "needs-person", subject: `${task.id.slice(0, 8)} ${task.title}`, detail: `${this.host.isActing() ? "" : "Would hand over: "}${reason}` });
    const previous = this.rescues[task.id] ?? { count: MAX_RESCUES_PER_TASK, handledStopAt: null };
    this.rescues[task.id] = { ...previous, handledStopAt: this.host.listTasks().find((candidate) => candidate.id === task.id)?.updatedAt ?? task.updatedAt };
  }

  private async rescue(task: Task): Promise<void> {
    const previous = this.rescues[task.id] ?? { count: 0, handledStopAt: null };
    const subject = `${task.id.slice(0, 8)} ${task.title}`;
    try {
      const documents = await this.host.documentsOf(task.id);
      const decision = await this.writer({
        title: task.title,
        description: task.description,
        goal: task.goal?.condition ?? null,
        failureReason: task.failureReason ?? "",
        failureKind: task.failureKind,
        diagnosis: documents.diagnosis?.content ?? null,
        review: documents.review?.content ?? null,
        developerCommands: this.host.developerCommandsOf(task.homeProjectId),
        attempt: previous.count + 1,
      });
      const checked = this.guard(task, decision);
      await this.apply(task, checked, subject);
      const acted = this.host.isActing() && (checked.verdict === "rewrite-proof" || checked.verdict === "retry");
      this.rescues[task.id] = { count: previous.count + (acted ? 1 : 0), handledStopAt: this.host.listTasks().find((candidate) => candidate.id === task.id)?.updatedAt ?? task.updatedAt };
    } catch (error) {
      this.host.reportError(`The Task Rescue Worker could not handle task ${task.id}`, error);
      this.rescues[task.id] = { ...previous, handledStopAt: task.updatedAt };
    }
  }

  private guard(task: Task, decision: RescueDecision): RescueDecision {
    if (decision.verdict !== "rewrite-proof") return decision;
    if (!task.goal || !decision.goal?.trim()) return { verdict: "needs-person", reason: `Worker muốn sửa cách chứng minh nhưng không đưa ra goal mới: ${decision.reason}`, goal: null };
    if (!keepsEveryThreshold(task.goal.condition, decision.goal)) {
      return { verdict: "needs-person", reason: `Goal mới làm mất một ngưỡng hoặc con số của goal cũ, nên worker không tự sửa. Lý do worker muốn sửa: ${decision.reason}`, goal: null };
    }
    return decision;
  }

  private async apply(task: Task, decision: RescueDecision, subject: string): Promise<void> {
    const isActing = this.host.isActing();
    const would = isActing ? "" : "Would ";
    if (decision.verdict === "leave") {
      this.record({ kind: "check", subject, detail: `Left as it is: ${decision.reason}` });
      return;
    }
    if (decision.verdict === "needs-person") {
      if (isActing) await this.host.markNeedsPerson(task.id, decision.reason);
      this.record({ kind: "needs-person", subject, detail: `${would}${isActing ? "Needs a person" : "hand it to a person"}: ${decision.reason}` });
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
    if (isActing) await this.host.resume(task.id);
    this.record({ kind: "task-retried", subject, detail: `${would}${isActing ? "Resumed" : "resume"} as it is: ${decision.reason}` });
  }

  private record(entry: { kind: WorkerActivity["kind"]; subject: string | null; detail: string }): void {
    const activity: WorkerActivity = { at: this.host.now().toISOString(), kind: entry.kind, pullRequest: entry.subject, url: null, detail: entry.detail, runId: null, durationMs: null, costUsd: null };
    this.activity = [activity, ...this.activity].slice(0, MAX_ACTIVITY);
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.statePath), { recursive: true });
    await writeFile(this.statePath, `${JSON.stringify({ rescues: this.rescues, activity: this.activity }, null, 2)}\n`, "utf8");
  }
}
