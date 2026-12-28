import { criteriaOf, criteriaWithoutProof, splitCriterion } from "./acceptance-proof.ts";
import type { HandoverGap, HandoverGapCode, Task } from "./domain.ts";

export interface HandoverGapFacts {
  code: Exclude<HandoverGapCode, "proof-plan">;
  detail: string;
  items: readonly string[];
}

interface GapWords {
  reason: (count: number) => string;
  todo: string;
}

const EDIT_TO_ADD_PROOF = "sửa task: thêm “— Proof: …” vào cuối mỗi tiêu chí, hoặc “(kiểm tay)” nếu bạn tự kiểm";
const EDIT_BY_REASON = "sửa task theo từng lý do ở trang chi tiết";

const GAP_WORDS: Record<HandoverGapFacts["code"], GapWords> = {
  "no-proof": { reason: (count) => `${count} tiêu chí chưa ghi cách chứng minh`, todo: EDIT_TO_ADD_PROOF },
  "no-criteria": { reason: () => "task chưa có tiêu chí hoàn thành", todo: "sửa task: thêm danh sách “Done when:”, mỗi dòng một tiêu chí kèm “— Proof: …”" },
  spec: { reason: (count) => `${count} điểm trong task cần bạn làm rõ`, todo: EDIT_BY_REASON },
  uncovered: { reason: () => "yêu cầu có phần chưa có tiêu chí nào kiểm", todo: "sửa task: thêm một dòng “Done when:” cho phần đó, hoặc bỏ nó khỏi yêu cầu" },
  "lands-locally": { reason: () => "repository không mở pull request", todo: "đổi cách landing của repository sang pull request" },
  "rescuer-off": { reason: () => "Task Rescue Worker đang tắt hoặc chỉ theo dõi repository này", todo: "bật Task Rescue Worker ở chế độ merge" },
  "no-developer": { reason: () => "repository này chưa có developer", todo: "gán một developer cho repository" },
  "refused-command": { reason: (count) => `developer không được chạy ${count} lệnh nghiệm thu`, todo: "thêm lệnh đó vào danh sách lệnh developer được chạy" },
};

const CARD_TODOS: Record<HandoverGapCode, string> = {
  "no-proof": "Sửa task: thêm “— Proof: …”.",
  "no-criteria": "Sửa task: thêm “Done when:”.",
  spec: "Sửa task cho rõ các điểm đó.",
  uncovered: "Thêm tiêu chí cho phần đó.",
  "lands-locally": "Đổi landing sang pull request.",
  "rescuer-off": "Bật nó ở tab Workers.",
  "no-developer": "Gán một developer cho nó.",
  "refused-command": "Cho phép developer chạy lệnh đó.",
  "proof-plan": "Sửa cách kiểm đó.",
};

const SAVED_DETAIL_STARTS: ReadonlyArray<readonly [string, HandoverGapFacts["code"]]> = [
  ["Each criterion must say how it is proven", "no-proof"],
  ["No criterion to prove", "no-criteria"],
  ["The task itself needs its author: ", "spec"],
  ["The request asks for more than its criteria cover: ", "uncovered"],
  ["The repository lands locally", "lands-locally"],
  ["The Task Rescue Worker is off", "rescuer-off"],
  ["The task has no developer", "no-developer"],
  ["The developer may not run", "refused-command"],
];
const SETTINGS_GAP_CODES: ReadonlySet<HandoverGapCode> = new Set(["rescuer-off", "no-developer"]);
export const DEVELOPER_MAY_NOT_RUN = "developer không được chạy lệnh này";
const GAP_LINE_PATTERN = /^- (.+)$/;
const EDIT_FIRST_CODES: ReadonlySet<HandoverGapCode> = new Set(["no-proof", "no-criteria"]);

// A gap a person closes in the settings: no other wording of the task closes it.
export function isSettingsGap({ code }: Pick<HandoverGap, "code">): boolean {
  return SETTINGS_GAP_CODES.has(code);
}

// A proof command that could not run on this machine: the environment is at fault, not the task.
function isStoppedByEnvironment({ proofPlan }: Task): boolean {
  return (proofPlan ?? []).some(({ status, detail }) => status === "cannot-run" && detail !== DEVELOPER_MAY_NOT_RUN);
}

// The reasons writing the task again could answer; none when only a setting or the environment can.
export function rewritableRefusalOf(task: Task): string[] | null {
  const gaps = task.isStoppedByPerson ? [] : handoverGapsShownOf(task);
  if (gaps.length === 0 || gaps.some(isSettingsGap) || isStoppedByEnvironment(task)) return null;
  return gaps.map((gap) => gap.detail || gap.reason);
}

export function handoverGapOf({ code, detail, items }: HandoverGapFacts): HandoverGap {
  const count = Math.max(items.length, 1);
  const { reason, todo } = GAP_WORDS[code];
  return { code, count, detail, reason: reason(count), todo, items: [...items] };
}

function outcomesWithoutProof(criteria: readonly string[]): string[] {
  return criteriaWithoutProof(criteria).map((criterion) => splitCriterion(criterion).outcome);
}

function savedGapOf(line: string, unproven: readonly string[]): HandoverGap {
  const [start, code] = SAVED_DETAIL_STARTS.find(([text]) => line.startsWith(text)) ?? ["", "spec"];
  if (code === "no-proof") return handoverGapOf({ code, detail: line, items: unproven });
  const isExplained = code === "spec" || code === "uncovered";
  return handoverGapOf({ code, detail: line, items: isExplained ? [line.slice(start.length)] : [] });
}

function joinedByCode(gaps: readonly HandoverGap[]): HandoverGap[] {
  const codes = [...new Set(gaps.map((gap) => gap.code))].filter((code) => code !== "proof-plan");
  return codes.map((code) => {
    const same = gaps.filter((gap) => gap.code === code);
    return handoverGapOf({ code, detail: same.map((gap) => gap.detail).join("\n"), items: same.flatMap((gap) => gap.items) });
  });
}

function gapsOfSavedTask(task: Task): HandoverGap[] {
  const criteria = task.criteria.length > 0 ? task.criteria : criteriaOf(task.description);
  const unproven = outcomesWithoutProof(criteria);
  const lines = (task.failureReason ?? "").split(/\r?\n/).flatMap((line) => GAP_LINE_PATTERN.exec(line)?.[1] ?? []);
  const gaps = joinedByCode(lines.map((line) => savedGapOf(line, unproven)));
  if (gaps.length > 0) return gaps;
  if (unproven.length > 0) return [handoverGapOf({ code: "no-proof", detail: "", items: unproven })];
  return criteria.length === 0 && !task.goal ? [handoverGapOf({ code: "no-criteria", detail: "", items: [] })] : [];
}

export function handoverGapsShownOf(task: Task): HandoverGap[] {
  if (task.stage !== "failed" || task.stopKind !== "not-ready") return [];
  return task.handoverGaps && task.handoverGaps.length > 0 ? task.handoverGaps : gapsOfSavedTask(task);
}

export function gapCardTodoOf(code: HandoverGapCode): string {
  return CARD_TODOS[code];
}

export function gapReasonsText(gaps: readonly HandoverGap[]): string {
  return [...new Set(gaps.map((gap) => gap.reason))].join("; ");
}

export function gapTodosText(gaps: readonly HandoverGap[]): string {
  return [...new Set(gaps.map((gap) => gap.todo))].join("; ");
}

export function rejectionTextFor(gaps: readonly HandoverGap[]): string {
  return `Task bị từ chối: ${gapReasonsText(gaps)}. Bạn cần ${gapTodosText(gaps)}.`;
}

export function rejectionTextOf(task: Task): string | null {
  const gaps = handoverGapsShownOf(task);
  return gaps.length > 0 ? rejectionTextFor(gaps) : null;
}

export function mustEditBeforeResume(task: Task): boolean {
  return handoverGapsShownOf(task).some((gap) => EDIT_FIRST_CODES.has(gap.code));
}
