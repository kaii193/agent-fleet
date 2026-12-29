import type { TaskQuestion } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";
import { readQuestions } from "../src/goal-verdict.ts";
import { isOwnersChoice, withOwnerConfirmation } from "../src/owner-choice.ts";
import { runCheck } from "../src/check-compare.ts";
import { countReturn, isSafeToRerun, placesBlockedIn, rerunCommandsIn } from "../src/review-returns.ts";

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
    expect(placesBlockedIn(REPORT("src/price.ts:12"))).toEqual(["src/price.ts"]);
    expect(rerunCommandsIn(REPORT("src/price.ts:12"))).toEqual(["node qc/price.mjs"]);
  });

  it("counts the same file at another line, as the same problem", () => {
    const first = countReturn(null, REPORT("src/price.ts:12"), ["node qc/one.mjs"], "qc");
    const second = countReturn(first, REPORT("app/src/price.ts:80"), [], "qc");
    expect([first.count, second.count]).toEqual([1, 2]);
    expect(first.commands).toEqual(["node qc/one.mjs", "node qc/price.mjs"]);
  });

  it("starts again at one when the problem is somewhere else", () => {
    const first = countReturn(null, REPORT("src/price.ts:12"), [], "qc");
    expect(countReturn(first, REPORT("src/login.ts:3"), [], "qc").count).toBe(1);
  });
});

describe("what does not count as the same problem", () => {
  it("tells files with the same name in different folders apart", () => {
    const first = countReturn(null, REPORT("app/cart/page.tsx:9"), [], "qc");
    expect(countReturn(first, REPORT("app/login/page.tsx:9"), [], "qc").count).toBe(1);
  });

  it("reads a path with a bracketed folder whole, and drops the brackets around a path", () => {
    expect(placesBlockedIn(REPORT("app/orders/[id]/page.tsx:9"))).toEqual(["app/orders/[id]/page.tsx"]);
    expect(placesBlockedIn(REPORT("app/(shop)/page.tsx:9"))).toEqual(["app/(shop)/page.tsx"]);
    expect(placesBlockedIn(REPORT("(src/a.ts:3) [b](src/b.ts:4)"))).toEqual(["src/a.ts", "src/b.ts"]);
    const first = countReturn(null, REPORT("app/orders/[id]/page.tsx:9"), [], "qc");
    expect(countReturn(first, REPORT("app/users/[id]/page.tsx:9"), [], "qc").count).toBe(1);
  });

  it("does not count the document a finding quotes its rule from", () => {
    const first = countReturn(null, REPORT("src/a.ts:1` trái `CLAUDE.md:10"), [], "code");
    expect(first.places).toEqual(["src/a.ts"]);
    expect(countReturn(first, REPORT("src/b.ts:1` trái `CLAUDE.md:55"), [], "code").count).toBe(1);
  });
});

describe("the command that shows a problem", () => {
  it.each([
    ["node qc/price.mjs", true],
    [".venv/Scripts/python -m pytest tests/test_price.py -q", true],
    ["pnpm test --run src/digit.test.ts 2>&1", true],
    ["git checkout origin/master -- src && node x.mjs", false],
    ["cd app; git stash", false],
    ['bash -c "git push origin x"', false],
    ["gh pr merge 3", false],
    ['"git" checkout .', false],
    ['"C:/Program Files/Git/bin/git.exe" stash', false],
    ["node x.mjs > src/a.ts", false],
    ["node $(cat f)", false],
  ])("is run by Agent Fleet only when it leaves git and files alone: %s", (command, expected) => {
    expect(isSafeToRerun(command)).toBe(expected);
  });

  it("is given up at its time limit even while something it started keeps running", async () => {
    const startedAt = Date.now();
    const result = await runCheck(`node -e "setTimeout(() => {}, 20000)"; echo done`, process.cwd(), 1000);
    expect(result.isTimedOut).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
  }, 15_000);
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
    [asked("Overwrite existing saved records on import?", "yes", "high"), true],
    [asked("Drop the old phone column in the migration?", "yes", "high"), true],
    [asked("Ghi đè dữ liệu cũ khi nhập lại?", "có", "high"), true],
    [asked("Which role can edit orders?", "admin", "high"), true],
    [asked("Apply the discount before or after the shipping fee?", "before", "high"), true],
    [asked("Có tính thuế VAT không?", "có", "high"), true],
    [asked("Ai được xem số điện thoại của khách?", "chủ tin", "high"), true],
    [asked("Tên tiền tố của khoá cache là gì?", "gf", "high"), false],
    [asked("Migrate the button to the new component?", "yes", "high"), false],
    [asked("Should the dropdown show sample data?", "yes", "high"), false],
    [asked("Load the data on open or on scroll?", "on open", "high"), false],
    [asked("May the tool description go beyond the plan's wording?", "yes", "high"), false],
    [asked("Hiện đánh giá ở đầu hay cuối trang?", "đầu trang", "high"), false],
    [asked("Tên nút là gì, Giá hay Tiền?", "Giá", "low"), false],
  ])("asks the owner only about money, data and permissions: %o", (question, expected) => {
    expect(isOwnersChoice(question)).toBe(expected);
  });

  it("puts every owner choice in one box and keeps the other boxes", () => {
    const setup = "[before-merge] Thêm khoá vào server";
    const one = withOwnerConfirmation([setup], [asked("Giá có VAT không?", "có", "high")], true);
    const both = withOwnerConfirmation(one, [asked("Giá có VAT không?", "có", "high"), asked("Ai được xoá tin?", "chủ tin", "owner"), asked("Đặt nút ở đâu?", "trên", "high")], true);
    expect(both).toHaveLength(2);
    expect(both[1]).toContain("Giá có VAT không? → đã chọn: có; Ai được xoá tin? → đã chọn: chủ tin");
    expect(withOwnerConfirmation([setup], [asked("Đặt nút ở đâu?", "trên", "high")], true)).toEqual([setup]);
  });

  it("asks about an ordinary behaviour choice when no code review will judge it", () => {
    const question = asked("Send an e-mail on every edit?", "yes", "high");
    expect(withOwnerConfirmation([], [question], true)).toEqual([]);
    expect(withOwnerConfirmation([], [question], false)).toHaveLength(1);
    expect(withOwnerConfirmation([], [asked("Tên nút là gì?", "Lưu", "low")], false)).toEqual([]);
  });
});
