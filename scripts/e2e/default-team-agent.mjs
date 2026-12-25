// A stand-in for Claude for default-team-check.ts: it plays every role of the default team, writes
// the files the daemon's own gates ask for, and records the exact arguments the daemon gave it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";

const args = process.argv.slice(2);
const prompt = await text(process.stdin);
const instructionsFlag = args.indexOf("--append-system-prompt-file");
const instructions = instructionsFlag === -1 ? "" : readFileSync(args[instructionsFlag + 1], "utf8");
const everything = `${prompt}\n${instructions}`;
const role = basename(process.cwd()).split("-")[0];
const risk = /agent-fleet task "Risk (low|medium|high)"/.exec(everything)?.[1] ?? "medium";
const emit = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
const say = (words) => emit({ type: "assistant", message: { content: [{ type: "text", text: words }] } });
const reportPath = () => /Write your report to exactly (.+?\.md)/.exec(prompt)?.[1];

function supervise() {
  return `Risk: ${risk}\nCommit: feat(shop): note the ${risk} risk\nIssue: not-required\nReasons: clear\nUncovered: none\nSpec: none\nProof 1: \`node check.mjs ${risk}\``;
}

function plan() {
  const planPath = /Write the plan to exactly (.+?\.md) \(/.exec(prompt)[1];
  writeFileSync(planPath, `# Plan\n\n1. Write ${risk}.txt\n\n## Tiêu chí\n- File ${risk}.txt có chữ ${risk} — Bằng chứng: Script in PASS\n\n## Decisions\n- None\n\n## Cần người làm\n- None\n`);
  const [, repository] = /the first is the current directory\):\n- ([\w-]+)/.exec(prompt) ?? [];
  writeFileSync(join(dirname(planPath), "order.json"), JSON.stringify({ order: [[repository]] }));
  return "Planned.";
}

function develop() {
  if (prompt.startsWith("/goal")) say("Goal set: the criteria");
  writeFileSync(join(process.cwd(), `${risk}.txt`), `${risk}\n`);
  return "Goal: met — the file is there";
}

function review() {
  const path = reportPath();
  if (prompt.startsWith("You are the code reviewer")) {
    writeFileSync(path, "Không có lỗi.\n\n## Gợi ý\n\nSummary: Code ổn.\nVerdict: clear\n");
    return "Reviewed.";
  }
  const evidence = `qc/1-${risk}.txt`;
  mkdirSync(join(dirname(path), "qc"), { recursive: true });
  writeFileSync(join(dirname(path), evidence), `PASS ${risk}.txt says ${risk}\n`);
  const criterion = /^1\. (.+)$/m.exec(prompt.slice(prompt.indexOf("The criteria:")))?.[1];
  writeFileSync(
    path,
    `## Tiêu chí hoàn thành\n\n### 1. ${criterion}\n\n**Kết quả:** Đạt\n\n**Đã thử:** chạy script trong thư mục của developer.\n\n**Bằng chứng:**\n\n\`\`\`\nPASS ${risk}.txt says ${risk}\n\`\`\`\n\n**Tệp:** \`${evidence}\`\n\n<sub>Lệnh: \`node check.mjs ${risk}\`</sub>\n\n## Cần người làm\n- None\n\nSummary: Mọi tiêu chí đều chạy.\nVerdict: clear\n`,
  );
  return "Verified.";
}

const ROLES = { supervise, plan, dev: develop, review };

if (args.includes("stream-json")) {
  const session = `fake-${process.pid}`;
  const recordDirectory = process.env.AGENT_FLEET_FAKE_AGENT_DIR;
  if (existsSync(recordDirectory)) appendFileSync(join(recordDirectory, "runs.jsonl"), `${JSON.stringify({ role, risk, args, skills: /Your skills are: ([^.]+)\./.exec(everything)?.[1] ?? null })}\n`);
  emit({ type: "system", subtype: "init", session_id: session, cwd: process.cwd(), model: "fake" });
  const result = ROLES[role]?.() ?? "Nothing to do.";
  emit({ type: "result", subtype: "success", is_error: false, session_id: session, num_turns: 1, total_cost_usd: 0, result });
} else {
  process.stdout.write("Một thay đổi nhỏ trong cửa hàng.");
}
