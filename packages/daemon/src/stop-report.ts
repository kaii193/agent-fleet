import type { LedgerRound, StopKind, Task, TaskBudget } from "@agent-fleet/shared";

// Written by the daemon from what it recorded, with no model in between, so the person can decide
// from one page (docs/design/phase-3-finish-or-stop.md, 5.6).

const WHY: Record<StopKind, string> = {
  budget: "it used its budget",
  stalled: "rounds stopped buying progress or new information",
  oscillating: "the code went back to an earlier state without meeting more criteria",
  blocked: "the developer showed the work cannot be done here",
  environment: "a check failed in a way no code change can fix (the environment)",
  permission: "a check needs a command the developer may not run",
  question: "a question that changes what gets built is waiting for an answer",
  probe: "an acceptance command cannot run here",
};

const PLAIN_WHY: Record<StopKind, string> = {
  budget: "Task đã dùng hết ngân sách vòng chạy.",
  stalled: "Các vòng gần nhất không đạt thêm tiêu chí nào và không gặp lỗi mới, chạy tiếp cũng vậy.",
  oscillating: "Code quay lại trạng thái cũ mà không đạt thêm tiêu chí nào.",
  blocked: "Developer báo việc này không làm được trên máy này.",
  environment: "Kiểm thử hỏng vì môi trường (service, key), sửa code không chữa được.",
  permission: "Kiểm thử cần một lệnh developer không được chạy.",
  question: "Có câu hỏi ảnh hưởng tới kết quả đang chờ bạn trả lời.",
  probe: "Lệnh nghiệm thu của task không chạy được ở đây.",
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
  return `${task.spent.rounds}/${allowed} rounds · ${task.spent.runs} agent runs · ${hours}/${budget.hours} h · ${cost}`;
}

function criteriaTable(ledger: readonly LedgerRound[], criteria: readonly string[]): string[] {
  const last = ledger.at(-1);
  if (!last && criteria.length === 0) return ["No round was checked yet."];
  const metIn = (criterion: string) => ledger.find((round) => round.met.includes(criterion))?.round ?? null;
  const all = [...new Set([...criteria, ...(last?.met ?? []), ...(last?.notMet ?? [])])];
  if (all.length === 0) return ["The task has no criteria the verifier could check."];
  return ["| Criterion | Now | Met first in round |", "|---|---|---|", ...all.map((criterion) => `| ${criterion.replace(/\|/g, "/")} | ${last?.met.includes(criterion) ? "met" : "not met"} | ${metIn(criterion) ?? "—"} |`)];
}

function lastRounds(ledger: readonly LedgerRound[]): string[] {
  return ledger.slice(-3).map((round) => {
    const files = Object.entries(round.files).map(([repository, list]) => `${repository}: ${list.slice(0, 6).join(", ")}${list.length > 6 ? ` (+${list.length - 6})` : ""}`).join("; ");
    return `- Round ${round.round}: ${round.judgement || "not judged"}. Files: ${files || "none"}.${round.failures.length > 0 ? ` Failing: ${round.failures.slice(0, 2).join(" ; ")}` : ""}`;
  });
}

export function renderStopReport(task: Task, kind: StopKind, reason: string, budget: TaskBudget, criteria: readonly string[]): string {
  const because = reason.charAt(0).toUpperCase() + reason.slice(1);
  return [
    `# Stopped: ${task.title}`,
    "",
    `Why: ${WHY[kind]}. ${because}`,
    "",
    `Spent: ${budgetLine(task, budget)}`,
    "",
    "## Criteria",
    "",
    ...criteriaTable(task.ledger, criteria),
    "",
    "## Last rounds",
    "",
    ...(task.ledger.length > 0 ? lastRounds(task.ledger) : ["No round was checked."]),
    "",
    ...(task.questions.some((question) => question.status === "open") ? ["## Questions waiting for you", "", ...task.questions.filter((question) => question.status === "open").map((question) => `- ${question.question} (agent assumed: ${question.assumed})`), ""] : []),
    "## What you can do",
    "",
    ...OPTIONS,
    "",
  ].join("\n");
}

export function plainStopLine(kind: StopKind, task: Task, budget: TaskBudget): string {
  const met = task.ledger.at(-1)?.met.length ?? 0;
  const total = new Set([...(task.ledger.at(-1)?.met ?? []), ...(task.ledger.at(-1)?.notMet ?? [])]).size;
  const progress = total > 0 ? ` Đã đạt ${met}/${total} tiêu chí.` : "";
  return `${PLAIN_WHY[kind]}${progress} Đã dùng ${task.spent.rounds}/${budget.rounds + task.spent.granted} vòng. Xem stop.md để quyết.`;
}
