import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

const SUMMARY_MODEL = "haiku";
const SUMMARY_TIMEOUT_MS = 90_000;
const MAX_REPORT_LENGTH = 6_000;
const MAX_SUMMARY_LENGTH = 500;
const SYSTEM_PROMPT = [
  "You rewrite failure reports from an automated coding pipeline for the person who owns the task.",
  "The work was done by AI agents, never by the reader, so do not say the reader did anything.",
  "Reply with one or two short sentences in Vietnamese, in plain everyday words: what went wrong, and what the person needs to do, or that the system retries by itself.",
  "When accepting the current result is a reasonable choice, say they can press Pass to move on.",
  "No file paths, no command output, no English jargon unless it is a product or command name. Reply with those sentences only.",
].join(" ");

export class PlainSummaryError extends Error {
  override name = "PlainSummaryError";
}

export interface FailureToSummarize {
  title: string;
  needsPerson: boolean;
  report: string;
}

export type PlainSummarizer = (failure: FailureToSummarize) => Promise<string>;

export function createPlainSummarizer(claudeExecutable: string): PlainSummarizer {
  return (failure) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        claudeExecutable,
        ["-p", "--model", SUMMARY_MODEL, "--tools", "", "--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands", "--max-turns", "1", "--output-format", "text", "--system-prompt", SYSTEM_PROMPT],
        { cwd: tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: SUMMARY_TIMEOUT_MS },
      );
      let output = "";
      let errors = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString("utf8")));
      child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString("utf8")));
      child.once("error", (error) => reject(new PlainSummaryError(`Could not run ${claudeExecutable} to summarize "${failure.title}": ${error.message}`)));
      child.once("close", (exitCode) => {
        const summary = output.replace(/\s+/g, " ").trim();
        if (exitCode !== 0 || !summary) {
          reject(new PlainSummaryError(`Summarizing "${failure.title}" exited with ${exitCode ?? "a signal"}: ${(errors || output).slice(-300)}`));
          return;
        }
        resolve(summary.length <= MAX_SUMMARY_LENGTH ? summary : `${summary.slice(0, MAX_SUMMARY_LENGTH)}…`);
      });
      const status = failure.needsPerson ? "needs a person" : "the system retries it by itself";
      child.stdin.end(`Task: ${failure.title}\nStatus: ${status}\nReport:\n${failure.report.slice(-MAX_REPORT_LENGTH)}\n`);
    });
}
