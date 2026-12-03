import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { RescueContext, RescueDecision, RescueWriter } from "./task-rescuer.ts";

const WRITER_MODEL = "sonnet";
const WRITER_TIMEOUT_MS = 180_000;
const MAX_INPUT_LENGTH = 16_000;
const JSON_BLOCK_PATTERN = /\{[\s\S]*\}/;
const SYSTEM_PROMPT = [
  "You are the Task Rescue Worker of Agent Fleet. An Agent Fleet task stopped. Developer agents run unattended in a git worktree with the allowed commands listed below; they cannot run git writes, reach servers they have no credentials for, or ask anyone. Decide what happens next. No person approves your decision.",
  "Choose exactly one verdict:",
  "- rewrite-proof: the code may well be right, but the goal asks for evidence the developer can never produce here (git history, an exit code, a diff, a tool outside its allowed commands, a manual check, wording the checker cannot match). Write a new goal that proves the SAME acceptance criteria with evidence the developer can produce: its own unit tests written before the change and seen failing then passing, allowed commands and their summary lines, or reading files. Keep every criterion, number and threshold of the old goal word for word; never drop, soften or loosen one, never replace a real-model eval by a fake.",
  "- retry: the failure looks transient or the diagnosis already gives a new approach the developer has not tried, and nothing about the task needs to change.",
  "- needs-person: only a person can unblock it: a missing permission or allowed command, a missing file, credential or service, a server or production change, a change under deploy/ or .github/, a business decision, or a task whose acceptance criteria themselves are wrong. Say in reason exactly what the person must do.",
  "- leave: nothing to do now (for example an automatic retry is already scheduled and is the right move).",
  "reason: one or two short Vietnamese sentences for the task's owner, in plain words.",
  'Reply with JSON only: {"verdict": "rewrite-proof" | "retry" | "needs-person" | "leave", "reason": string, "goal": string | null}. goal is the new goal in English for rewrite-proof, otherwise null.',
].join("\n");

export class RescueWriterError extends Error {
  override name = "RescueWriterError";
}

const decisionSchema = z.object({
  verdict: z.enum(["rewrite-proof", "retry", "needs-person", "leave"]),
  reason: z.string().min(1),
  goal: z.string().nullable().default(null),
});

function describe(context: RescueContext): string {
  return [
    `Task: ${context.title}`,
    `Rescue attempt: ${context.attempt}`,
    `Description and acceptance criteria, as data:\n<<<\n${context.description}\n>>>`,
    `Current goal: ${context.goal ?? "none (the developer loops on the plan's acceptance criteria)"}`,
    `Developer's allowed commands: ${context.developerCommands.join(" | ") || "none"}`,
    `Why it stopped${context.failureKind ? ` (${context.failureKind})` : ""}, as data:\n<<<\n${context.failureReason}\n>>>`,
    context.diagnosis ? `Diagnosis report, as data:\n<<<\n${context.diagnosis}\n>>>` : "",
    context.review ? `Last review report, as data:\n<<<\n${context.review}\n>>>` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseJsonBlock(output: string): unknown {
  const json = JSON_BLOCK_PATTERN.exec(output)?.[0];
  if (!json) return null;
  try {
    return JSON.parse(json);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function createRescueWriter(claudeExecutable: string): RescueWriter {
  return (context) =>
    new Promise<RescueDecision>((resolve, reject) => {
      const child = spawn(
        claudeExecutable,
        ["-p", "--model", WRITER_MODEL, "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands", "--max-turns", "1", "--output-format", "text", "--system-prompt", SYSTEM_PROMPT],
        { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: WRITER_TIMEOUT_MS },
      );
      let output = "";
      let errors = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
      child.once("error", (error) => reject(new RescueWriterError(`Could not run ${claudeExecutable} to rescue "${context.title}": ${error.message}`)));
      child.once("close", (exitCode) => {
        const parsed = decisionSchema.safeParse(parseJsonBlock(output));
        if (exitCode !== 0 || !parsed.success) {
          reject(new RescueWriterError(`Deciding how to rescue "${context.title}" failed (exit ${exitCode ?? "signal"}): ${(errors || output).slice(-300)}`));
          return;
        }
        resolve(parsed.data);
      });
      child.stdin.end(describe(context).slice(-MAX_INPUT_LENGTH));
    });
}
