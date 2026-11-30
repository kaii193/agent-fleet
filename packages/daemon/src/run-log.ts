import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunEvent } from "@agent-fleet/shared";
import { runEventSchema } from "./run-event-schema.ts";

export class CorruptRunLogError extends Error {
  override name = "CorruptRunLogError";
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function parseLoggedEvent(runId: string, line: string, lineNumber: number): RunEvent {
  const parsed = runEventSchema.safeParse(JSON.parse(line));
  if (!parsed.success) throw new CorruptRunLogError(`Run log ${runId} line ${lineNumber} has an unexpected shape`);
  return parsed.data;
}

function parseLoggedEvents(runId: string, text: string): RunEvent[] {
  const lines = text.split("\n");
  const linesStillBeingWritten = text.endsWith("\n") ? 0 : 1;
  const completeLines = lines.slice(0, lines.length - linesStillBeingWritten).filter((line) => line.length > 0);
  return completeLines.map((line, index) => parseLoggedEvent(runId, line, index + 1));
}

export class RunLog {
  private readonly directory: string;
  private readonly openStreams = new Map<string, WriteStream>();

  constructor(directory: string) {
    this.directory = directory;
  }

  async prepare(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
  }

  append(runId: string, event: RunEvent): void {
    const stream = this.openStreams.get(runId) ?? this.openStream(runId);
    stream.write(`${JSON.stringify(event)}\n`);
  }

  close(runId: string): Promise<void> {
    const stream = this.openStreams.get(runId);
    if (!stream) return Promise.resolve();
    this.openStreams.delete(runId);
    return new Promise((resolve, reject) => {
      stream.once("error", reject);
      stream.end(resolve);
    });
  }

  async read(runId: string): Promise<RunEvent[]> {
    try {
      return parseLoggedEvents(runId, await readFile(this.pathFor(runId), "utf8"));
    } catch (error) {
      if (isFileNotFound(error)) return [];
      throw error;
    }
  }

  private openStream(runId: string): WriteStream {
    const stream = createWriteStream(this.pathFor(runId), { flags: "a" });
    this.openStreams.set(runId, stream);
    return stream;
  }

  private pathFor(runId: string): string {
    return join(this.directory, `${runId}.jsonl`);
  }
}
