import { appendFileSync } from "node:fs";
import { text } from "node:stream/consumers";

const SLOW_REPLY_MS = 3_000;
const input = await text(process.stdin);
const title = /^Task: (.*)$/m.exec(input)?.[1] ?? "";
const kind = input.includes("<brief>") ? "description" : "failure";
appendFileSync(process.env.AGENT_FLEET_FAKE_SUMMARY_LOG, `${JSON.stringify({ kind, title, input })}\n`);

function replyTo(brief) {
  if (kind === "failure") return "Một dịch vụ bên ngoài chưa trả lời. Hệ thống sẽ tự thử lại.";
  if (brief.includes("answer with a file name")) return "Sửa tệp src/cart/total.ts để giỏ hàng tính đúng.";
  if (brief.includes("refund")) return "Khách nhận lại đúng số tiền khi trả một món hàng.";
  return "Khách thấy đúng tổng tiền ngay trong giỏ hàng, kể cả khi dùng mã giảm giá.";
}

if (input.includes("answer slowly")) await new Promise((done) => setTimeout(done, SLOW_REPLY_MS));
if (title.includes("fake model fails")) {
  process.stderr.write("the fake model fails on purpose");
  process.exitCode = 1;
} else process.stdout.write(replyTo(input));
