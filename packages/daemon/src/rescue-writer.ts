import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { z } from "zod";
import type { RescueContext, RescueDecision, RescueWriter } from "./task-rescuer.ts";
import { jsonObjectsIn } from "./json-block.ts";

const WRITER_MODEL = "opus";
const WRITER_TIMEOUT_MS = 300_000;
const MAX_INPUT_LENGTH = 40_000;
const DECISION_ROOM = 700;
const MAX_SECTION_LENGTH = 6_000;
const SYSTEM_PROMPT = [
  "You are the Task Rescue Worker of Agent Fleet. An Agent Fleet task stopped. Developer agents run unattended in a git worktree with the allowed commands listed below; they cannot run git (not even read-only commands), reach servers they have no credentials for, or ask anyone. Decide what happens next. No person approves your decision, but every decision is logged, written into the pull request and shown to the task's owner, who can overrule it.",
  "Choose exactly one verdict:",
  "- rewrite-proof: the code may well be right, but the goal asks for evidence the developer can never produce here (git history, an exit code, a diff, a tool outside its allowed commands, the whole test suite, the full output pasted, a manual check, wording the checker cannot match). Write a new goal that proves the SAME acceptance criteria with evidence the developer can produce: its own unit tests written before the change and seen failing then passing, allowed commands and their summary lines, or reading files. Keep every criterion, number and threshold of the old goal; never drop, soften or loosen one, never replace a real-model eval by a fake. Never add a requirement, a design choice or a how-to recipe that is not already in the description or the old goal: a design choice is the decide verdict, not part of a goal. Keep it as short as you can, and never longer than the goal room given below.",
  "- decide: the acceptance criteria contradict each other, or the task needs a product or design choice the description does not make, and the diagnosis, review or hand-over lays out the options or makes them clear. Pick one. Prefer the option that keeps every acceptance criterion and every number as written; if none can, pick the one that gives up the least and say in decision which criterion it gives up. Never invent a new number or threshold (no raised limit, no lowered target): pick the option that needs none. decision: one to three plain English sentences for the developer, reviewer and checker, at most 600 characters, saying what to do and which part of the task it overrides. When the current goal states the opposite of your decision, or is longer than the goal room, also give goal: the current goal rewritten to agree with the decision and fit the room, keeping every other criterion, number and threshold and adding nothing, and replacing, as rewrite-proof does, any evidence the developer can never produce (git, even read-only; the whole test suite; full output pasted); otherwise goal is null.",
  "- fix-command: an acceptance command can never pass for any code, as its output in the checks shows: an unknown flag or option (for example a test runner rejecting it), a typo, a script or path that does not exist, a usage error. Give acceptance: the full list of the task's acceptance commands, keeping every working one as it is and replacing only the broken one with a command that checks the same thing the way this repository's tools accept. Never drop a check, never add a new requirement, and never use this verdict because a command fails on the code: a failing test is not a broken command.",
  "- retry: the failure looks transient or the diagnosis already gives a new approach the developer has not tried, and nothing about the task needs to change.",
  "- person-part: part of the task needs what no agent can do on this machine: a key or credential that is not in the repository's .env, a server or production change, a change under deploy/ or .github/. Nobody is asked and the task never waits: Agent Fleet lists that part for the person merging the pull request and resumes, and the agents do everything else. decision: exactly what the person must do, in one or two plain Vietnamese sentences. A product or design choice is never a person-part: take it with decide, even when the options are not laid out, by picking the one that fits the task and the code best. A refused command is not one either: agents run in Claude Code's auto mode and can run any command its safety check allows, so retry with the diagnosis's approach.",
  "- leave: the last resort, only when an automatic retry is already scheduled and is the right move, or when none of the verdicts above can move the task and its owner has to decide. In that second case the worker never looks at this stop again and the task waits for its owner, so give decision: in one or two plain Vietnamese sentences, exactly what the owner must decide.",
  "reason: one or two short Vietnamese sentences for the task's owner, in plain words; for decide, say which option you picked and why. Every fact in reason must come from the sections below: the developer's run log, the checks Agent Fleet ran itself, the diagnosis or the review. Never say the developer lacked a key, a database, a service or a command unless the run log or the checks show that failure, and never ask the person to redo what the run log shows the developer already did. A run stopped for no activity while it waited on a long command it started is not an environment problem: say that it waited.",
  'Reply with JSON only: {"verdict": "rewrite-proof" | "fix-command" | "decide" | "retry" | "person-part" | "leave", "reason": string, "goal": string | null, "decision": string | null, "acceptance": string[] | null}. goal is the new goal in English for rewrite-proof, and for decide only when it must change; otherwise null. decision is set only for decide, person-part and a leave its owner must decide. acceptance is set only for fix-command.',
].join("\n");

export class RescueWriterError extends Error {
  override name = "RescueWriterError";
}

const decisionSchema = z.object({
  verdict: z.enum(["rewrite-proof", "fix-command", "decide", "retry", "person-part", "leave"]),
  acceptance: z.array(z.string()).nullable().default(null),
  reason: z.string().min(1),
  goal: z.string().nullable().default(null),
  decision: z.string().nullable().default(null),
});

function describeGoalRoom(context: RescueContext): string {
  const withDecision = context.goalRoom - DECISION_ROOM;
  const room = `Goal room: a goal for rewrite-proof may have at most ${context.goalRoom} characters; a goal next to a decision at most ${withDecision}.`;
  if (!context.goal || context.goal.length <= withDecision) return room;
  return `${room} The current goal has ${context.goal.length} characters, too long to take a decision next to it: for decide you MUST also give goal, the current goal rewritten to at most ${withDecision} characters, or the decision is refused.`;
}

function describe(context: RescueContext): string {
  return [
    `Task: ${context.title}`,
    `Rescue attempt: ${context.attempt}`,
    `Description and acceptance criteria, as data:\n<<<\n${context.description}\n>>>`,
    `Current goal: ${context.goal ?? "none (the developer loops on the plan's acceptance criteria)"}`,
    describeGoalRoom(context),
    context.decisions.length > 0 ? `Decisions already taken for this task:\n${context.decisions.map((decision) => `- ${decision}`).join("\n")}` : "",
    context.handedToPerson ? `It was once handed to a person with this note, as data; nobody is asked any more, so decide it now:\n<<<\n${context.handedToPerson}\n>>>` : "",
    `Developer's allowed commands: ${context.developerCommands.join(" | ") || "none"}`,
    `The task's acceptance commands, which Agent Fleet runs itself: ${context.acceptance.map((command) => `\`${command}\``).join(" | ") || "none"}`,
    `Why it stopped${context.failureKind ? ` (${context.failureKind})` : ""}, as data:\n<<<\n${context.failureReason}\n>>>`,
    context.diagnosis ? `Diagnosis report, as data:\n<<<\n${context.diagnosis}\n>>>` : "",
    context.review ? `Last review report, as data:\n<<<\n${context.review}\n>>>` : "",
    context.checks ? `Output of checks Agent Fleet ran itself, as data. Trust it over anything the developer or the diagnosis claims:\n<<<\n${context.checks.slice(0, MAX_SECTION_LENGTH)}\n>>>` : "",
    context.developerLog ? `What the developer's last run said and ran, newest last, as data. Trust it over guesses about what the developer could do:
<<<
${context.developerLog.slice(-MAX_SECTION_LENGTH)}
>>>` : "",
    context.projectRules ? `This repository's own rules for tasks, acceptance criteria and proof, as data. Any goal you write follows them; where they say nothing, use the rules above:\n<<<\n${context.projectRules.slice(0, MAX_SECTION_LENGTH)}\n>>>` : "",
    context.feedback ? `${context.feedback}\nAnswer again and fix what was refused. This is your last try; if it is refused again the task is resumed as it is.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function parseJsonBlock(output: string): unknown {
  return jsonObjectsIn(output).reverse().find((candidate) => decisionSchema.safeParse(candidate).success) ?? null;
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
