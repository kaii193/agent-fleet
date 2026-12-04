import { execFile } from "node:child_process";
import type { IssueSource } from "@agent-fleet/shared";
import { z } from "zod";

export class IssueSourceError extends Error {
  override name = "IssueSourceError";
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  url: string;
}

export interface IssueReader {
  listLabeledIssues(repoPath: string, label: string): Promise<GitHubIssue[]>;
}

export interface IssuePollerHost {
  repoPathOf(projectId: string): string;
  hasTaskForIssue(projectId: string, issueNumber: number): boolean;
  createTaskFromIssue(source: IssueSource, issue: GitHubIssue): Promise<void>;
  persist(): Promise<void>;
  reportError(message: string, error: unknown): void;
  now(): Date;
}

const GH_TIMEOUT_MS = 60_000;
const GH_MAX_ISSUES = "50";
const GH_MAX_BUFFER_BYTES = 20 * 1024 * 1024;
const MAX_LABEL_LENGTH = 50;
const ERROR_MESSAGE_LENGTH = 300;

const issueListSchema = z.array(z.object({ number: z.number().int(), title: z.string(), body: z.string(), url: z.string() }));

function shorten(text: string): string {
  const singleLine = text.replace(/\s+/g, " ").trim();
  return singleLine.length <= ERROR_MESSAGE_LENGTH ? singleLine : `${singleLine.slice(0, ERROR_MESSAGE_LENGTH)}…`;
}

export const ghIssueReader: IssueReader = {
  listLabeledIssues(repoPath, label) {
    const args = ["issue", "list", "--state", "open", "--label", label, "--limit", GH_MAX_ISSUES, "--json", "number,title,body,url"];
    return new Promise((resolve, reject) => {
      execFile("gh", args, { cwd: repoPath, timeout: GH_TIMEOUT_MS, maxBuffer: GH_MAX_BUFFER_BYTES, windowsHide: true }, (error, stdout, stderr) => {
        if (error) {
          reject(new IssueSourceError(`gh issue list failed in ${repoPath}: ${shorten(stderr || error.message)}`));
          return;
        }
        let json: unknown;
        try {
          json = JSON.parse(stdout);
        } catch (parseError) {
          reject(new IssueSourceError(`gh issue list returned text that is not JSON: ${shorten(parseError instanceof Error ? parseError.message : String(parseError))}`));
          return;
        }
        const parsed = issueListSchema.safeParse(json);
        if (!parsed.success) {
          reject(new IssueSourceError(`gh issue list returned an unexpected shape: ${shorten(parsed.error.message)}`));
          return;
        }
        resolve(parsed.data);
      });
    });
  },
};

export function validateLabel(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) throw new IssueSourceError("An issue source needs a label");
  if (trimmed.length > MAX_LABEL_LENGTH) throw new IssueSourceError(`Labels are limited to ${MAX_LABEL_LENGTH} characters`);
  return trimmed;
}

export class IssuePoller {
  private readonly sources: Map<string, IssueSource>;
  private readonly reader: IssueReader;
  private readonly host: IssuePollerHost;
  private readonly polling = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(sources: readonly IssueSource[], reader: IssueReader, host: IssuePollerHost) {
    this.sources = new Map(sources.map((source) => [source.projectId, source]));
    this.reader = reader;
    this.host = host;
  }

  start(intervalMs: number): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.pollAll().catch((error: unknown) => this.host.reportError("Polling GitHub issues failed", error));
    }, intervalMs);
    this.timer.unref();
  }

  list(): IssueSource[] {
    return [...this.sources.values()];
  }

  save(source: Pick<IssueSource, "projectId" | "label" | "workflowId" | "isEnabled">): IssueSource {
    const previous = this.sources.get(source.projectId);
    const saved: IssueSource = {
      projectId: source.projectId,
      label: validateLabel(source.label),
      workflowId: source.workflowId,
      isEnabled: source.isEnabled,
      lastPolledAt: previous?.lastPolledAt ?? null,
      lastError: previous?.lastError ?? null,
      importedCount: previous?.importedCount ?? 0,
    };
    this.sources.set(saved.projectId, saved);
    return saved;
  }

  remove(projectId: string): void {
    this.sources.delete(projectId);
  }

  async pollAll(): Promise<void> {
    for (const source of this.sources.values()) {
      if (source.isEnabled) await this.poll(source.projectId);
    }
  }

  async poll(projectId: string): Promise<IssueSource> {
    const source = this.sources.get(projectId);
    if (!source) throw new IssueSourceError(`No issue source for project ${projectId}`);
    if (this.polling.has(projectId)) return source;
    this.polling.add(projectId);
    try {
      const issues = await this.reader.listLabeledIssues(this.host.repoPathOf(projectId), source.label);
      const fresh = issues.filter((issue) => !this.host.hasTaskForIssue(projectId, issue.number)).sort((left, right) => left.number - right.number);
      for (const issue of fresh) await this.host.createTaskFromIssue(source, issue);
      return this.record(projectId, { lastError: null, importedCount: source.importedCount + fresh.length });
    } catch (error) {
      if (!(error instanceof IssueSourceError || error instanceof SyntaxError)) throw error;
      return this.record(projectId, { lastError: error.message });
    } finally {
      this.polling.delete(projectId);
      await this.host.persist();
    }
  }

  private record(projectId: string, patch: Partial<IssueSource>): IssueSource {
    const current = this.sources.get(projectId);
    if (!current) throw new IssueSourceError(`No issue source for project ${projectId}`);
    const next: IssueSource = { ...current, ...patch, lastPolledAt: this.host.now().toISOString() };
    this.sources.set(projectId, next);
    return next;
  }
}
