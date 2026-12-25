import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { RunEvent } from "@agent-fleet/shared";
import { executableCommand } from "./executable-command.ts";
import { killProcessTree } from "./process-tree.ts";
import { parseStreamLine } from "./stream-parser.ts";
import { UsageReader, type MessageUsage } from "./usage-reader.ts";

const STDERR_TAIL_MAX_LENGTH = 4096;

export type ClaudeRunExit =
  | { outcome: "exited"; exitCode: number | null; stderrTail: string }
  | { outcome: "spawn-failed"; message: string };

export interface ClaudeRunHandle {
  readonly pid: number | undefined;
  readonly finished: Promise<ClaudeRunExit>;
  stop(): Promise<void>;
}

export interface StartClaudeRunInput {
  executable: string;
  args: readonly string[];
  cwd: string;
  prompt: string;
  env?: Readonly<Record<string, string>> | undefined;
  onEvent: (event: RunEvent) => void;
  onUsage?: ((usage: MessageUsage) => void) | undefined;
}

function appendToTail(tail: string, chunk: string): string {
  const combined = tail + chunk;
  return combined.length <= STDERR_TAIL_MAX_LENGTH ? combined : combined.slice(-STDERR_TAIL_MAX_LENGTH);
}

export function startClaudeRun(input: StartClaudeRunInput): ClaudeRunHandle {
  const { file, prefix } = executableCommand(input.executable);
  const child = spawn(file, [...prefix, ...input.args], {
    cwd: input.cwd,
    env: { ...process.env, ...input.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  let stderrTail = "";
  let hasExited = false;

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderrTail = appendToTail(stderrTail, chunk);
  });

  child.stdin.on("error", (error) => {
    stderrTail = appendToTail(stderrTail, `\n[agent-fleet] failed to write prompt to stdin: ${error.message}`);
  });
  child.stdin.end(input.prompt);

  const stdoutLines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const usageReader = new UsageReader();
  stdoutLines.on("line", (line) => {
    const usage = usageReader.read(line);
    if (usage) input.onUsage?.(usage);
    for (const event of parseStreamLine(line)) input.onEvent(event);
  });

  const finished = new Promise<ClaudeRunExit>((resolve) => {
    child.once("error", (error) => {
      hasExited = true;
      resolve({ outcome: "spawn-failed", message: `Failed to start ${input.executable}: ${error.message}` });
    });
    child.once("close", (exitCode) => {
      hasExited = true;
      resolve({ outcome: "exited", exitCode, stderrTail });
    });
  });

  return {
    pid: child.pid,
    finished,
    async stop() {
      if (hasExited || child.pid === undefined) return;
      await killProcessTree(child.pid);
    },
  };
}
