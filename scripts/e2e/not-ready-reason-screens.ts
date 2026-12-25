import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { handoverGapOf, rejectionTextFor, type Task } from "../../packages/shared/src/index.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";

const SHOP = "p-shop";
const VIEWPORT = { width: 1500, height: 1000 };
const CRITERIA = ["Áp mã giảm giá hai lần chỉ trừ một lần", "Tổng tiền không bao giờ âm", "Mã hết hạn bị từ chối", "Đơn không có mã vẫn tính như cũ"];
const DESCRIPTION = `Sửa lỗi tính mã giảm giá trong giỏ hàng.\n\nDone when:\n${CRITERIA.map((criterion) => `- ${criterion}`).join("\n")}`;
const PROVEN_DESCRIPTION = `Sửa lỗi tính mã giảm giá trong giỏ hàng.\n\nDone when:\n${CRITERIA.map((criterion, index) => `- ${criterion} — Proof: \`node test/case-${index + 1}.mjs\``).join("\n")}`;
const DETAIL = `Each criterion must say how it is proven, after "— Proof: …", or be marked "(kiểm tay)": ${CRITERIA.join("; ")}`;
const FAILURE_REASON = `The task was not queued, because it could not run to its pull request without a person:\n- ${DETAIL}\nStop report: C:\\data\\tasks\\sample\\stop.md`;
const OLD_LINE = "Task chưa đủ điều kiện để giao cho agent chạy tới pull request mà không cần người. Đã dùng 0/8 vòng. Xem stop.md để quyết.";
const REASON = "4 tiêu chí chưa ghi cách chứng minh";
const TODO = "sửa task: thêm “— Proof: …”";
const CARD_TODO = "Sửa task: thêm “— Proof: …”";
const KEPT_FIELDS = ["title", "goal", "acceptance", "mode", "priority", "risk", "dependsOn", "waitForMerge", "targetBranch", "parentId", "integrationBranch"] as const;

const gaps = [handoverGapOf({ code: "no-proof", detail: DETAIL, items: CRITERIA })];
const newLine = rejectionTextFor(gaps);
const stopped: Partial<Task> = { homeProjectId: SHOP, description: DESCRIPTION, stage: "failed", stopKind: "not-ready", failureReason: FAILURE_REASON, priority: "P1", risk: "high", goal: { condition: "Giỏ hàng tính đúng tiền", rounds: 5 } };
const CASES = [
  { id: "new", name: "a task refused by this version", shots: ["7-card", "7-detail", "8-edit-open"], task: makeTask({ ...stopped, id: "new", title: "Sửa mã giảm giá", handoverGaps: gaps, needsPerson: newLine, failureSummary: newLine }) },
  { id: "old", name: "a task refused before this version", shots: ["7-card-old-state", "7-detail-old-state", "8-edit-open-old-state"], task: makeTask({ ...stopped, id: "old", title: "Sửa mã giảm giá (bản cũ)", needsPerson: OLD_LINE, failureSummary: OLD_LINE }) },
];

const shotsDir = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "agent-fleet-not-ready-shots-"));
let failures = 0;

function check(name: string, passed: boolean, detail = ""): void {
  if (!passed) failures += 1;
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

async function checkCase({ page, requests }: any, { id, name, shots, task }: (typeof CASES)[number]): Promise<void> {
  const card = `[data-task-id="${id}"]`;
  await waitUntil(`the card of ${name}`, () => page.evaluate(`Boolean(document.querySelector(${JSON.stringify(card)}))`));
  const cardText: string = await page.evaluate(`document.querySelector(${JSON.stringify(`${card} [data-testid="task-status-line"]`)}).innerText`);
  check(`${name}: the card says the real reason and what to do`, cardText.includes(REASON) && cardText.includes(CARD_TODO) && !cardText.includes("(tệp)") && !cardText.includes("stop.md"), cardText);
  await page.shoot(shots[0]);
  await page.evaluate(`document.querySelector(${JSON.stringify(card)}).click()`);
  await waitUntil("the task page", () => page.exists("task-needs-you"));
  await sleep(500);
  const detail: string = await page.evaluate(`document.querySelector('[data-testid="task-detail"]').innerText`);
  const needed = await page.text("needs-person");
  check(`${name}: the task page says the real reason and what to do`, needed.includes(REASON) && needed.includes(TODO), needed);
  check(`${name}: no "(tệp)" anywhere on the task page`, !detail.includes("(tệp)"));
  const items: string[] = await page.evaluate(`[...document.querySelectorAll('[data-testid="handover-gap-items"] li')].map((item) => item.innerText)`);
  check(`${name}: the task page lists the 4 criteria`, CRITERIA.every((criterion) => items.includes(criterion)) && items.length === CRITERIA.length, items.join(" | "));
  await page.shoot(shots[1]);
  check(`${name}: it says to edit first, with the form open and no Resume`, (await page.exists("edit-before-resume")) && (await page.exists("edit-task-form")) && !(await page.exists("resume-task-button")), await page.text("edit-before-resume"));
  const isSaveOff = await page.evaluate(`document.querySelector('[data-testid="save-task-edit"]').disabled`);
  await page.type("edit-task-description", PROVEN_DESCRIPTION);
  await waitUntil("the save button", () => page.evaluate(`!document.querySelector('[data-testid="save-task-edit"]').disabled`));
  await page.evaluate(`document.querySelector('[data-testid="save-task-edit"]').scrollIntoView({ block: "center" })`);
  await sleep(300);
  await page.shoot(shots[2]);
  check(`${name}: unchanged text cannot be saved`, isSaveOff);
  await page.click("save-task-edit");
  const sent = await waitUntil("the saved edit", async () => requests.find((request: any) => request.method === "updateTask" && request.params.taskId === id && request.ok !== null));
  const changed = KEPT_FIELDS.filter((field) => JSON.stringify(sent.params.draft[field]) !== JSON.stringify(task[field]));
  check(`${name}: saving sends the new text and leaves every other field as it was`, sent.ok && sent.params.draft.description === PROVEN_DESCRIPTION && changed.length === 0, sent.error ?? `changed fields: ${changed.join(", ") || "none"}`);
  await waitUntil("the task to go through intake again", () => page.evaluate(`!document.querySelector('[data-testid="edit-before-resume"]')`));
  check(`${name}: after saving, the refusal is gone from the page`, !(await page.evaluate(`document.querySelector('[data-testid="task-detail"]').innerText`)).includes(REASON));
  await page.evaluate(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  await sleep(500);
}

await buildAppWhenOutdated();
await withIsolatedApp(
  { name: "not-ready", projects: [{ id: SHOP, name: "shop" }], createState: () => ({ runs: [], tasks: CASES.map(({ task }) => task) }), shotsDir, viewport: VIEWPORT } as any,
  async (session: any) => {
    await session.page.click("tab-tasks");
    for (const sample of CASES) await checkCase(session, sample);
  },
);
console.log(`Screenshots: ${shotsDir}`);
console.log(failures === 0 ? "PASS" : `FAIL (${failures})`);
process.exit(failures === 0 ? 0 : 1);
