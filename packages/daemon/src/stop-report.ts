import type { LedgerRound, StopKind, Task, TaskBudget } from "@agent-fleet/shared";

// Written by the daemon from what it recorded, with no model in between, so the person can decide
// from one page (docs/design/phase-3-finish-or-stop.md, 5.6).

const PLAIN_WHY: Record<StopKind, string> = {
  budget: "Task đã dùng hết ngân sách vòng chạy.",
  stalled: "Các vòng gần nhất không đạt thêm tiêu chí nào và không gặp lỗi mới, chạy tiếp cũng vậy.",
  oscillating: "Code quay lại trạng thái cũ mà không đạt thêm tiêu chí nào.",
  blocked: "Developer báo việc này không làm được trên máy này.",
  environment: "Kiểm thử hỏng vì môi trường (service, key), sửa code không chữa được.",
  permission: "Kiểm thử cần một lệnh developer không được chạy.",
  question: "Có câu hỏi ảnh hưởng tới kết quả đang chờ bạn trả lời.",
  probe: "Lệnh nghiệm thu của task không chạy được ở đây.",
  "not-ready": "Task chưa đủ điều kiện để giao cho agent chạy tới pull request mà không cần người.",
};

const OPTIONS = [
  "- **Resume**: chạy tiếp. Nếu dừng vì hết ngân sách, Resume cấp thêm 4 vòng.",
  "- **Sửa goal hoặc tiêu chí** rồi Resume, khi cách chứng minh hiện tại không dùng được.",
  "- **Pass → Done**: mở pull request với phần đã làm.",
  "- **Delete**: bỏ task.",
];

export function budgetLine(task: Task, budget: TaskBudget): string {
  const allowed = budget.rounds + task.spent.granted;
  const hours = (task.spent.activeMs / 3_600_000).toFixed(1);
  const cost = budget.costUsd === null ? `$${task.spent.costUsd.toFixed(2)}` : `$${task.spent.costUsd.toFixed(2)} / $${budget.costUsd}`;
  return `${task.spent.rounds}/${allowed} vòng · ${task.spent.runs} lượt agent · ${hours}/${budget.hours} giờ · ${cost}`;
}

const JUDGEMENT_WORDS: Record<string, string> = { progress: "có tiến triển", "no-progress": "không tiến triển", oscillating: "quay lại trạng thái cũ" };

function plainJudgement(judgement: string): string {
  const kind = /^(progress|no-progress|oscillating)/.exec(judgement)?.[1];
  const detail = judgement.split(": ").slice(1).join(": ");
  return kind ? `${JUDGEMENT_WORDS[kind] ?? kind}${detail ? ` (${detail})` : ""}` : judgement || "chưa chấm";
}

function criteriaTable(ledger: readonly LedgerRound[], criteria: readonly string[]): string[] {
  const last = ledger.at(-1);
  if (!last && criteria.length === 0) return ["Chưa có vòng nào được kiểm."];
  const metIn = (criterion: string) => ledger.find((round) => round.met.includes(criterion))?.round ?? null;
  const all = [...new Set([...criteria, ...(last?.met ?? []), ...(last?.notMet ?? [])])];
  if (all.length === 0) return ["Task không có tiêu chí nào để verifier kiểm."];
  return ["| Tiêu chí | Hiện tại | Đạt lần đầu ở vòng |", "|---|---|---|", ...all.map((criterion) => `| ${criterion.replace(/\|/g, "/")} | ${last?.met.includes(criterion) ? "đạt" : "chưa đạt"} | ${metIn(criterion) ?? "—"} |`)];
}

function lastRounds(ledger: readonly LedgerRound[]): string[] {
  return ledger.slice(-3).map((round) => {
    const files = Object.entries(round.files).map(([repository, list]) => `${repository}: ${list.slice(0, 6).join(", ")}${list.length > 6 ? ` (+${list.length - 6})` : ""}`).join("; ");
    return `- Vòng ${round.round}: ${plainJudgement(round.judgement)}. File đã sửa: ${files || "không có"}.${round.failures.length > 0 ? ` Lỗi: ${round.failures.slice(0, 2).join(" ; ")}` : ""}`;
  });
}

export function renderStopReport(task: Task, kind: StopKind, reason: string, budget: TaskBudget, criteria: readonly string[]): string {
  const open = task.questions.filter((question) => question.status === "open");
  return [
    `# Đã dừng: ${task.title}`,
    "",
    PLAIN_WHY[kind],
    "",
    `Đã tiêu: ${budgetLine(task, budget)}`,
    "",
    "## Tiêu chí",
    "",
    ...criteriaTable(task.ledger, criteria),
    "",
    "## Các vòng gần nhất",
    "",
    ...(task.ledger.length > 0 ? lastRounds(task.ledger) : ["Chưa có vòng nào được kiểm."]),
    "",
    ...(open.length > 0 ? ["## Câu hỏi đang chờ bạn", "", ...open.map((question) => `- ${question.question} (developer đã giả định: ${question.assumed})`), ""] : []),
    "## Bạn có thể làm gì",
    "",
    ...OPTIONS,
    "",
    "## Chi tiết kỹ thuật",
    "",
    reason,
    "",
  ].join("\n");
}

export function plainStopLine(kind: StopKind, task: Task, budget: TaskBudget): string {
  const met = task.ledger.at(-1)?.met.length ?? 0;
  const total = new Set([...(task.ledger.at(-1)?.met ?? []), ...(task.ledger.at(-1)?.notMet ?? [])]).size;
  const progress = total > 0 ? ` Đã đạt ${met}/${total} tiêu chí.` : "";
  return `${PLAIN_WHY[kind]}${progress} Đã dùng ${task.spent.rounds}/${budget.rounds + task.spent.granted} vòng. Xem stop.md để quyết.`;
}
