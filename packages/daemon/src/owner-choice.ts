import type { TaskQuestion } from "@agent-fleet/shared";
import type { RaisedQuestion } from "./goal-verdict.ts";

// Only a choice about money, stored data or who may see or do something is the owner's to make.
// The words catch one the developer reported as an ordinary behaviour change.
const OWNER_TOPIC_PATTERN =
  /(?<!\p{L})(?:(?<!đánh )giá(?! trị)|tiền(?! tố| đề| xử lý| điều kiện)|số điện thoại|ai được|thanh toán|phí|thuế|cọc|khuyến mãi|mua|xo[áa]|xóa|ghi đè|(?:mất )?dữ liệu(?: (?:cá nhân|cũ|đã lưu|khách|người dùng))|mất dữ liệu|quyền|vai trò|đăng nhập|phone numbers?|prices?|pay(?:ment)?s?|paid|charg\w*|fees?|tax(?:es)?|vat|discounts?|deposits?|refunds?|billing|delet\w*|overwrit\w*|migrations?|(?:migrat|drop(?:s|p))\w* (?:\S+ ){0,4}(?:columns?|tables?|records?|data)|drop (?:\S+ ){0,4}(?:columns?|tables?|records?|data)|(?:existing|saved|stored|old|personal|customers?'?|users?'?) (?:\S+ )?(?:data|records?|rows?)|permissions?|roles?|access|sign[- ]?in|log[- ]?in)(?!\p{L})/iu;
const CONFIRMATION_START = "[before-merge] Xác nhận giúp lựa chọn của developer: ";

export function isOwnersChoice({ question, assumed, impact }: Pick<RaisedQuestion, "question" | "assumed" | "impact">): boolean {
  return impact === "owner" || (impact === "high" && OWNER_TOPIC_PATTERN.test(`${question} ${assumed}`.normalize("NFC")));
}

// One box for the whole pull request, however many choices there are. When no code review will judge
// the ordinary behaviour choices, they are the owner's too.
export function withOwnerConfirmation(todos: readonly string[], questions: readonly TaskQuestion[], isJudgedByReview: boolean): string[] {
  const choices = questions.filter((question) => question.status === "assumed" && (isOwnersChoice(question) || (!isJudgedByReview && question.impact === "high")));
  const others = todos.filter((todo) => !todo.startsWith(CONFIRMATION_START));
  if (choices.length === 0) return others;
  return [...others, `${CONFIRMATION_START}${choices.map(({ question, assumed }) => `${question} → đã chọn: ${assumed}`).join("; ")}`];
}
