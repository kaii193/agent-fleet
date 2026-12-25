import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { text } from "node:stream/consumers";

const POLL_MS = 50;
const SIGN_OF_LIFE_MS = 20;
const PRICED_MODEL = "claude-haiku-5-5";
const OUTPUT_TOKENS_BEFORE = 200_000;
const OUTPUT_TOKENS_AFTER = 300_000;
const COST_BEFORE_USD = 0.1;
const COST_AFTER_USD = 0.15;
const CRITERION = "The change is there";
const LEAVE_A_CHILD_BEHIND = `const child = require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => undefined, 1000)"], { detached: true, stdio: "ignore", windowsHide: true }); child.unref(); console.log(child.pid);`;
const FAKE_DIR = process.env.AGENT_FLEET_FAKE_AGENT_DIR;
const SESSIONS_DIR = join(FAKE_DIR, "sessions");
const STARTS_LOG = join(FAKE_DIR, "starts.jsonl");
const worktree = process.cwd();
const role = basename(worktree).split("-")[0];

const optionOf = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : null);
const emit = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const hasFlag = (name) => existsSync(join(FAKE_DIR, name));
const readStarts = () => (existsSync(STARTS_LOG) ? readFileSync(STARTS_LOG, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function leaveChildBehind() {
  return new Promise((done) => {
    const parent = spawn(process.execPath, ["-e", LEAVE_A_CHILD_BEHIND], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    parent.stdout.once("data", (output) => {
      parent.stdout.destroy();
      done(Number(output));
    });
  });
}

function writePlan(instructions) {
  const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(instructions)?.[1];
  const orderPath = /Then write (.+?order\.json) as JSON/.exec(instructions)?.[1];
  if (planPath) writeFileSync(planPath, `# Plan\n\n## Tiêu chí\n- ${CRITERION} — Bằng chứng: Script in file\n\n## Decisions\n- None\n`);
  if (orderPath) writeFileSync(orderPath, JSON.stringify({ order: [["shop"]] }));
}

function writeReview(instructions, verdict) {
  const reportPath = /Write your report to exactly (.+?\.md)\./.exec(instructions)?.[1];
  if (!reportPath) return;
  const result = verdict === "clear" ? "Đạt" : "Chưa đạt";
  writeFileSync(
    reportPath,
    `# Review\n\n## Tiêu chí hoàn thành\n\n### 1. ${CRITERION}\n\n**Kết quả:** ${result}\n\n**Đã thử:** chạy script.\n\n**Bằng chứng:**\n\n\`\`\`\nok\n\`\`\`\n\n<sub>Lệnh: \`node -e "console.log('ok')"\`</sub>\n\nSummary: Reviewed.\nVerdict: ${verdict}\n`,
  );
}

function refuseToResume(session) {
  process.stderr.write(`No conversation found with session ID: ${session}\n`);
  emit({ type: "result", subtype: "error_during_execution", is_error: true, session_id: session, num_turns: 0, total_cost_usd: 0 });
  process.exitCode = 1;
}

function streamMessage(id, outputTokens) {
  emit({ type: "stream_event", event: { type: "message_start", message: { id, model: PRICED_MODEL, usage: { input_tokens: 0, output_tokens: 1 } } }, parent_tool_use_id: null });
  emit({ type: "stream_event", event: { type: "message_delta", usage: { output_tokens: outputTokens } }, parent_tool_use_id: null });
}

async function doRun(prompt) {
  const given = `${prompt}\n${optionOf("--append-system-prompt-file") ? readFileSync(optionOf("--append-system-prompt-file"), "utf8") : ""}`;
  const resumed = optionOf("--resume");
  const sessionFile = (id) => join(SESSIONS_DIR, `${id}.json`);
  const instructions = resumed && existsSync(sessionFile(resumed)) ? JSON.parse(readFileSync(sessionFile(resumed), "utf8")).instructions : given;
  const title = /agent-fleet task "([^"]+)"/.exec(instructions)?.[1] ?? "";
  const livingBefore = readStarts()
    .filter((start) => start.cwd === worktree)
    .flatMap((start) => [start.pid, start.childPid])
    .filter((pid) => pid && isAlive(pid));
  const draft = join(worktree, `draft-${title}.txt`);
  const draftBefore = existsSync(draft) ? readFileSync(draft, "utf8") : null;
  const isRefused = resumed !== null && (!existsSync(sessionFile(resumed)) || hasFlag(`refuse-resume-${title}`));
  const session = resumed ?? `fake-${process.pid}`;
  const childPid = role === "dev" && !resumed ? await leaveChildBehind() : null;
  if (role === "dev" && draftBefore === null) writeFileSync(draft, `half done by ${session}\n`);
  appendFileSync(STARTS_LOG, `${JSON.stringify({ title, role, pid: process.pid, childPid, cwd: worktree, session, resumed, isRefused, prompt, livingBefore, draftBefore, at: Date.now() })}\n`);
  const lifeLog = join(FAKE_DIR, `alive-${process.pid}-${Date.now()}.log`);
  writeFileSync(lifeLog, `${JSON.stringify({ title, cwd: worktree })}\n${Date.now()}\n`);
  setInterval(() => appendFileSync(lifeLog, `${Date.now()}\n`), SIGN_OF_LIFE_MS).unref();
  if (isRefused) {
    refuseToResume(session);
    return;
  }
  writeFileSync(sessionFile(session), JSON.stringify({ instructions }));
  emit({ type: "system", subtype: "init", session_id: session, cwd: worktree, model: "fake" });
  if (prompt.startsWith("/goal")) emit({ type: "assistant", message: { content: [{ type: "text", text: "Goal set: the criteria" }] } });
  const report = (cost, result) => emit({ type: "result", subtype: "success", is_error: false, session_id: session, num_turns: 1, total_cost_usd: cost, result });
  const spendsMoney = role === "dev" && hasFlag(`spend-${title}`);
  if (spendsMoney) streamMessage(`message-${process.pid}`, resumed ? OUTPUT_TOKENS_AFTER : OUTPUT_TOKENS_BEFORE);
  while (!hasFlag(`finish-${role}-${title}`)) await new Promise((done) => setTimeout(done, POLL_MS));
  if (role === "plan") writePlan(instructions);
  if (role === "review") writeReview(instructions, hasFlag(`clear-${title}`) ? "clear" : "blocking");
  if (role === "dev") writeFileSync(join(worktree, `${title}.txt`), `done by ${session}\n`);
  report(spendsMoney ? (resumed ? COST_AFTER_USD : COST_BEFORE_USD) : 0, role === "supervise" ? "Risk: low\nCommit: feat(shop): change the shop\nIssue: not-required\nReasons: clear" : "Goal: met — it works");
}

async function runOutsideTheJobOfTheDaemon() {
  const agent = spawn(process.execPath, process.argv.slice(1), { detached: true, stdio: "inherit", windowsHide: true, env: { ...process.env, AGENT_FLEET_FAKE_OUTLIVES_DAEMON: "" } });
  const [exitCode] = await once(agent, "exit");
  process.exit(exitCode ?? 1);
}

if (process.env.AGENT_FLEET_FAKE_OUTLIVES_DAEMON) await runOutsideTheJobOfTheDaemon();
process.stdout.on("error", () => undefined);
const prompt = await text(process.stdin);
mkdirSync(SESSIONS_DIR, { recursive: true });
if (process.argv.includes("stream-json")) await doRun(prompt);
else process.stdout.write("Một thay đổi nhỏ trong cửa hàng.");
