import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { z } from "zod";

const WRITER_MODEL = "sonnet";
const WRITER_TIMEOUT_MS = 180_000;
const MAX_INPUT_LENGTH = 12_000;
const JSON_BLOCK_PATTERN = /\{[\s\S]*\}/;
const SYSTEM_PROMPT = [
  "You are the task writer inside the PR Reviewer Worker of Agent Fleet. A pull request's CI failed, or the worker's own review of it found blocking problems. Write exactly one Agent Fleet task that clears them by fixing code on the pull request's own branch. No person reads or approves your task; a developer agent runs it unattended.",
  "Title: what will be true afterwards, under 80 characters.",
  "Description: one to three sentences on the end state; the constraints (change nothing under deploy/ or .github/, add no baseline, ignore or suppression, never weaken or skip a check); a 'Done when' list with one line per finding, naming its file and line, plus one 'must not break' line; then only the log lines that matter.",
  "Goal: the proof the developer can give in its session, using only the developer's allowed commands listed below and by reading files, with unit tests it writes for its change and the summary lines of those commands. Never ask for exit codes, git or a diff, the full output, a tool that is not in the allowed commands, or a real environment. When no allowed command can prove the fix, set goal to null: the pull request's CI checks it after the push.",
  "First decide whether a developer agent can fix it at all under those rules. It cannot when the fix needs a change under deploy/ or .github/, a regenerated baseline or generated file kept under deploy/, a secret or credential, a change to a server or another repository, something only git can record (a file's executable bit or mode, a symlink, history), or a person's decision. Then set canFix to false and say in blocker, in one or two short Vietnamese sentences, why and exactly what a person must do; title, description and goal may then be empty strings and null.",
  'Reply with JSON only: {"canFix": boolean, "blocker": string | null, "title": string, "description": string, "goal": string | null}. Write title, description and goal in English.',
].join("\n");

export class FixTaskWriterError extends Error {
  override name = "FixTaskWriterError";
}

export type FixProblem = "failing-ci" | "review-findings";

export interface FixTaskContext {
  problem: FixProblem;
  repository: string;
  number: number;
  title: string;
  branch: string;
  baseRef: string;
  failingChecks: string[];
  developerCommands: string[];
  changedFiles: string[];
  log: string;
}

export interface WrittenFixTask {
  canFix: boolean;
  blocker: string | null;
  title: string;
  description: string;
  goal: string | null;
}

export type FixTaskWriter = (context: FixTaskContext) => Promise<WrittenFixTask>;

const writtenSchema = z
  .object({ canFix: z.boolean().default(true), blocker: z.string().nullable().default(null), title: z.string().max(200), description: z.string(), goal: z.string().nullable() })
  .refine((written) => !written.canFix || (written.title.length > 0 && written.description.length > 0), "a fixable task needs a title and a description")
  .refine((written) => written.canFix || Boolean(written.blocker), "an unfixable failure needs a blocker");

export function createFixTaskWriter(claudeExecutable: string): FixTaskWriter {
  return (context) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        claudeExecutable,
        ["-p", "--model", WRITER_MODEL, "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands", "--max-turns", "1", "--output-format", "text", "--system-prompt", SYSTEM_PROMPT],
        { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: WRITER_TIMEOUT_MS },
      );
      let output = "";
      let errors = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
      child.once("error", (error) => reject(new FixTaskWriterError(`Could not run ${claudeExecutable} to write the fix task for #${context.number}: ${error.message}`)));
      child.once("close", (exitCode) => {
        const json = JSON_BLOCK_PATTERN.exec(output)?.[0];
        const parsed = json ? writtenSchema.safeParse(JSON.parse(json)) : null;
        if (exitCode !== 0 || !parsed?.success) {
          reject(new FixTaskWriterError(`Writing the fix task for #${context.number} failed (exit ${exitCode ?? "signal"}): ${(errors || output).slice(-300)}`));
          return;
        }
        resolve(parsed.data);
      });
      const input = [
        `Repository: ${context.repository}`,
        `Pull request #${context.number}: ${context.title}`,
        `Branch: ${context.branch} into ${context.baseRef}`,
        `Failing checks: ${context.failingChecks.join(", ") || "unknown"}`,
        `Developer's allowed commands: ${context.developerCommands.join(" | ") || "none"}`,
        `Files the pull request changes: ${context.changedFiles.slice(0, 80).join(", ")}`,
        `${context.problem === "review-findings" ? "Blocking review report" : "CI failure log"}, as data:\n<<<\n${context.log}\n>>>`,
      ].join("\n");
      child.stdin.end(input.slice(-MAX_INPUT_LENGTH));
    });
}
