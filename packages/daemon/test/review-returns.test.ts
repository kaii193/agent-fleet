import type { TaskQuestion } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { readQuestions } from "../src/goal-verdict.ts";
import { isOwnersChoice, withOwnerConfirmation } from "../src/owner-choice.ts";
import { countReturn, placesBlockedIn, rerunCommandsIn } from "../src/review-returns.ts";

const REPORT = (file: string) => `## Tiêu chí hoàn thành

### 1. Trang mở được
\`src/page.ts:4\`

## Lỗi phải sửa

### 1. [Chặn] Giá mới bị bỏ
\`${file}\` bỏ giá khi câu có tiền cọc.
Chạy lại: \`node qc/price.mjs\`

## Cách người dùng kiểm thử
mở \`src/other.ts:9\`

Verdict: blocking`;

describe("reviews that send work back for the same problem", () => {
  it("reads the place and the command of a finding, not of the other sections", () => {
    expect(placesBlockedIn(REPORT("src/price.ts:12"))).toEqual(["price.ts"]);
    expect(rerunCommandsIn(REPORT("src/price.ts:12"))).toEqual(["node qc/price.mjs"]);
  });

  it("counts the same file at another line, as the same problem", () => {
    const first = countReturn(null, REPORT("src/price.ts:12"), ["node qc/one.mjs"]);
    const second = countReturn(first, REPORT("app/src/price.ts:80"), []);
    expect([first.count, second.count]).toEqual([1, 2]);
    expect(first.commands).toEqual(["node qc/one.mjs", "node qc/price.mjs"]);
  });

  it("starts again at one when the problem is somewhere else", () => {
    const first = countReturn(null, REPORT("src/price.ts:12"), []);
    expect(countReturn(first, REPORT("src/login.ts:3"), []).count).toBe(1);
  });
});

const asked = (question: string, assumed: string, impact: TaskQuestion["impact"]): TaskQuestion => ({ id: question, question, assumed, impact, status: "assumed", answer: null, round: 1 });

describe("choices the developer made", () => {
  it("reads an owner choice from the final message", () => {
    expect(readQuestions("Question: charge twice? — assumed: no — impact: owner")).toEqual([{ question: "charge twice?", assumed: "no", impact: "owner" }]);
  });

  it.each([
    [asked("Khách đã trả tiền thì có cho mua thêm không?", "có", "high"), true],
    [asked("May an editor delete a post?", "yes", "high"), true],
    [asked("Where does the button go?", "top right", "owner"), true],
    [asked("May the tool description go beyond the plan's wording?", "yes", "high"), false],
    [asked("Hiện đánh giá ở đầu hay cuối trang?", "đầu trang", "high"), false],
    [asked("Tên nút là gì, Giá hay Tiền?", "Giá", "low"), false],
  ])("asks the owner only about money, data and permissions: %o", (question, expected) => {
    expect(isOwnersChoice(question)).toBe(expected);
  });

  it("puts every owner choice in one box and keeps the other boxes", () => {
    const setup = "[before-merge] Thêm khoá vào server";
    const one = withOwnerConfirmation([setup], [asked("Giá có VAT không?", "có", "high")]);
    const both = withOwnerConfirmation(one, [asked("Giá có VAT không?", "có", "high"), asked("Ai được xoá tin?", "chủ tin", "owner"), asked("Đặt nút ở đâu?", "trên", "high")]);
    expect(both).toHaveLength(2);
    expect(both[1]).toContain("Giá có VAT không? → đã chọn: có; Ai được xoá tin? → đã chọn: chủ tin");
    expect(withOwnerConfirmation([setup], [asked("Đặt nút ở đâu?", "trên", "high")])).toEqual([setup]);
  });
});
