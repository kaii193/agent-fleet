import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { text } from "node:stream/consumers";

const POLL_MS = 100;
const FAKE_DIR = process.env.AGENT_FLEET_FAKE_AGENT_DIR;
const prompt = await text(process.stdin);
const isRun = process.argv.includes("stream-json");
const role = basename(process.cwd()).split("-")[0];
const instructionsFlag = process.argv.indexOf("--append-system-prompt-file");
const instructions = instructionsFlag === -1 ? "" : readFileSync(process.argv[instructionsFlag + 1], "utf8");
const resumeFlag = process.argv.indexOf("--resume");
const session = resumeFlag === -1 ? `fake-${process.pid}` : process.argv[resumeFlag + 1];
const sessionFile = FAKE_DIR ? join(FAKE_DIR, `session-${session}.json`) : null;
const givenTitle = /agent-fleet task "([^"]+)"/.exec(`${prompt}\n${instructions}`)?.[1] ?? "";
const title = resumeFlag !== -1 && sessionFile && existsSync(sessionFile) ? JSON.parse(readFileSync(sessionFile, "utf8")) : givenTitle;
const emit = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);

async function waitForPermissionToFinish() {
  const isAllowed = () => existsSync(join(FAKE_DIR, "finish-all")) || existsSync(join(FAKE_DIR, `finish-${title}`));
  while (!isAllowed()) await new Promise((done) => setTimeout(done, POLL_MS));
}

async function doRun() {
  if (sessionFile) writeFileSync(sessionFile, JSON.stringify(title));
  emit({ type: "system", subtype: "init", session_id: session, cwd: process.cwd(), model: "fake" });
  if (role === "dev") {
    appendFileSync(join(FAKE_DIR, "starts.jsonl"), `${JSON.stringify({ title, pid: process.pid, at: new Date().toISOString() })}\n`);
    await waitForPermissionToFinish();
    writeFileSync(join(process.cwd(), `${title}.txt`), "done\n");
  }
  const result = role === "supervise" ? "Risk: low\nCommit: feat(shop): change the shop\nIssue: not-required\nReasons: clear" : "Goal: met — it works";
  emit({ type: "result", subtype: "success", is_error: false, session_id: session, num_turns: 1, total_cost_usd: 0, result });
}

if (isRun) await doRun();
else process.stdout.write("Một thay đổi nhỏ trong cửa hàng.");
