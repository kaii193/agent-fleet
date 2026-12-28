import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { z } from "zod";
import { lastMatchingIn } from "./json-block.ts";

const WRITER_MODEL = "opus";
const WRITER_TIMEOUT_MS = 300_000;
const MAX_FILES_NAMED = 80;
const SYSTEM_PROMPT = [
  "You are the task writer inside the PR Reviewer Worker of Agent Fleet. A pull request's CI failed, the worker's own review of it found blocking problems, or it conflicts with its base branch. Write exactly one Agent Fleet task that clears them by fixing code on the pull request's own branch. No person reads or approves your task; a developer agent runs it unattended.",
  "Title: what will be true afterwards, under 80 characters.",
  "Description: one to three sentences on the end state; the constraints (change nothing under deploy/ or .github/, add no baseline, ignore or suppression, never weaken or skip a check); a blank line; the criteria list described next; a blank line; then only the log lines that matter.",
  "Criteria list: a line that is exactly `Done when:`, then one line per finding, naming its file and line, then one 'must not break' line. Each criterion is a single line starting with `- `, and there is no blank line, sub-list or other text between them.",
  "Every criterion line, the 'must not break' line included, ends with ` — Proof: ` followed by one command in backticks and what that command must show, for example: - an empty cart no longer crashes checkout (src/cart.ts:42) — Proof: `npx vitest run src/cart-empty.test.ts` passes, and that new test opens checkout with an empty cart. Agent Fleet refuses the whole task when a single line has no Proof.",
  "The command of each Proof runs from the repository root, is one of the developer's allowed commands (a file name or option may follow it), and fails today on the pull request's branch, before the fix. Agent Fleet runs it there first and refuses the task when it already passes. So name a new test file the developer will write, with its full path next to the code it tests, also for the 'must not break' line, whose new test covers the behaviour that must stay. A test command that succeeds when the file is missing needs `test -f <file> && ` in front, when that is allowed. Use no $(...), no redirect of output to a file, and never '(kiểm tay)'.",
  "Goal: the proof the developer can give in its session, using only the developer's allowed commands listed below and by reading files, with unit tests it writes for its change and the summary lines of those commands. Never ask for exit codes, git or a diff, the full output, a tool that is not in the allowed commands, or a real environment. This task has no acceptance commands, so never let the goal run a script under scripts/ or eval/: Agent Fleet refuses that goal. When no allowed command can prove the fix, set goal to null: the pull request's CI checks it after the push.",
  "For a conflict, Agent Fleet merges the base branch into the developer's worktree before it starts, which leaves conflict markers in the files: the task is to resolve every one so both sides keep working, and the developer does not run the merge.",
  "First decide whether a developer agent can fix it at all under those rules. It cannot when the fix needs a change under deploy/ or .github/, a regenerated baseline or generated file kept under deploy/, a secret or credential, a change to a server or another repository, something only git can record (a file's executable bit or mode, a symlink, history), or a person's decision. Then set canFix to false and say in blocker, in one or two short Vietnamese sentences, why and exactly what a person must do; title, description and goal may then be empty strings and null.",
  'Reply with JSON only: {"canFix": boolean, "blocker": string | null, "title": string, "description": string, "goal": string | null}. Write title, description and goal in English.',
].join("\n");

export class FixTaskWriterError extends Error {
  override name = "FixTaskWriterError";
}

export type FixProblem = "failing-ci" | "review-findings" | "conflict";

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
  previous?: PreviousFixTask | undefined;
}

export interface PreviousFixTask {
  description: string;
  goal: string | null;
  gaps: string[];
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

function previousAttemptLines(previous: PreviousFixTask | undefined): string[] {
  if (!previous) return [];
  return [
    "Agent Fleet refused the task you wrote for this before. Write it again, complete, with every one of these gaps closed:",
    ...previous.gaps.map((gap) => `- ${gap}`),
    `The refused description, as data:\n<<<\n${previous.description}\n>>>`,
    `The refused goal: ${previous.goal ?? "none"}`,
  ];
}

const LOG_HEADINGS: Record<FixProblem, string> = { "failing-ci": "CI failure log", "review-findings": "Blocking review report", conflict: "What conflicts" };

export function fixTaskInputOf(context: FixTaskContext): string {
  return [
    `Repository: ${context.repository}`,
    `Pull request #${context.number}: ${context.title}`,
    `Branch: ${context.branch} into ${context.baseRef}`,
    `Failing checks: ${context.failingChecks.join(", ") || "unknown"}`,
    `Developer's allowed commands: ${context.developerCommands.join(" | ") || "none"}`,
    `Files the pull request changes: ${context.changedFiles.slice(0, MAX_FILES_NAMED).join(", ")}`,
    ...previousAttemptLines(context.previous),
    `${LOG_HEADINGS[context.problem]}, as data:\n<<<\n${context.log}\n>>>`,
  ].join("\n");
}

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
        const written = lastMatchingIn(output, writtenSchema);
        if (exitCode !== 0 || !written) {
          reject(new FixTaskWriterError(`Writing the fix task for #${context.number} failed (exit ${exitCode ?? "signal"}): ${(errors || output).slice(-300)}`));
          return;
        }
        resolve(written);
      });
      child.stdin.end(fixTaskInputOf(context));
    });
}
