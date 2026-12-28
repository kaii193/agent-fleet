import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const SLOW_REPLY_MS = 3_000;
const RELEASE_POLL_MS = 100;
const input = await text(process.stdin);
const title = /^Task: (.*)$/m.exec(input)?.[1] ?? "";
const kind = input.includes("<note>") ? "card" : input.includes("<brief>") ? "description" : "failure";
appendFileSync(process.env.AGENT_FLEET_FAKE_SUMMARY_LOG, `${JSON.stringify({ kind, title, input })}\n`);

const CARD_SENTENCES = [
  ["setup", (name) => ["Server staging còn thiếu khoá bản đồ.", `Thêm khoá ${name} vào server.`]],
  ["a pull request", () => ["CI đang lỗi, không agent nào sửa tiếp.", "Sửa CI rồi merge PR."]],
  ["the rescue agent", () => ["Quy tắc nhập và quy tắc xuất trái nhau.", "Chọn giữ một trong hai quy tắc."]],
  ["lacks information", () => ["Task chưa nói xuất file dạng nào.", "Ghi rõ CSV hay Excel."]],
  ["waits for a decision", () => ["Task dừng vì chưa rõ giữ địa chỉ bao lâu.", "Chọn thời hạn giữ địa chỉ."]],
];

function sameWorkKeyOf(item) {
  return /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/.exec(item)?.[0] ?? /\b\d{2,5}\b/.exec(item)?.[0] ?? item;
}

function cardReplyTo(note) {
  if (title.includes("answer with a file name")) return JSON.stringify({ what: "Thiếu khoá trong apps/web/.env.", todo: "Sửa tệp apps/web/.env.", groups: [[1]] });
  const items = [...note.matchAll(/^(\d+)\. (.*)$/gm)].map(([, number, text]) => ({ number: Number(number), key: sameWorkKeyOf(text) }));
  const groups = [...new Set(items.map(({ key }) => key))].map((key) => items.filter((item) => item.key === key).map(({ number }) => number));
  const kindLine = /^Kind: (.*)$/m.exec(input)?.[1] ?? "";
  const [what, todo] = CARD_SENTENCES.find(([words]) => kindLine.includes(words))[1](items[0].key);
  return JSON.stringify({ what, todo, groups });
}

function replyTo(brief) {
  if (kind === "card") return cardReplyTo(/<note>\n([\s\S]*)\n<\/note>/.exec(brief)[1]);
  if (kind === "failure") return "Một dịch vụ bên ngoài chưa trả lời. Hệ thống sẽ tự thử lại.";
  if (brief.includes("answer with a file name")) return "Sửa tệp src/cart/total.ts để giỏ hàng tính đúng.";
  if (brief.includes("refund")) return "Khách nhận lại đúng số tiền khi trả một món hàng.";
  return "Khách thấy đúng tổng tiền ngay trong giỏ hàng, kể cả khi dùng mã giảm giá.";
}

if (input.includes("answer slowly")) await new Promise((done) => setTimeout(done, SLOW_REPLY_MS));
if (kind === "card" && title.includes("answer when released")) {
  while (!existsSync(process.env.AGENT_FLEET_FAKE_SUMMARY_RELEASE)) await new Promise((done) => setTimeout(done, RELEASE_POLL_MS));
}

function isFirstCardCall() {
  const calls = readFileSync(process.env.AGENT_FLEET_FAKE_SUMMARY_LOG, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return calls.filter((call) => call.kind === "card" && call.title === title).length === 1;
}

const isFailingOnce = kind === "card" && title.includes("fails the first time") && isFirstCardCall();
if (title.includes("fake model fails") || isFailingOnce) {
  process.stderr.write("the fake model fails on purpose");
  process.exitCode = 1;
} else process.stdout.write(replyTo(input));
