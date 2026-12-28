import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Task } from "../../packages/shared/src/index.ts";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";

const SHOP = "p-shop";
const TWO_CLOCK_TICKS_MS = 32_000;
const SUMMARY_WAIT_MS = 60_000;
const TEMPLATE = "Task đã dừng và chờ bạn quyết. Mở task xem lý do rồi trả lời.";
const SUMMARY = "Task dừng vì chưa rõ giữ địa chỉ bao lâu. Chọn thời hạn giữ địa chỉ.";

interface Sample {
  id: string;
  kind: string;
  title: string;
}

const SUMMARIZED: Sample = { id: "summarized", kind: "đã có tóm tắt", title: "Lưu địa chỉ khách hàng" };
const FAILED: Sample = { id: "failed-once", kind: "tóm tắt đã lỗi", title: "Xoá địa chỉ cũ (fails the first time)" };
const PENDING: Sample = { id: "pending", kind: "tóm tắt đang chờ", title: "Sửa địa chỉ giao hàng (answer when released)" };
const SAMPLES = [SUMMARIZED, FAILED, PENDING];

const shotsDir = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "agent-fleet-card-restart-shots-"));
const work = mkdtempSync(join(tmpdir(), "agent-fleet-card-restart-calls-"));
const callLog = join(work, "calls.log");
const releaseFile = join(work, "release");
let failed = 0;

function check(name: string, isPassed: boolean): void {
  if (!isPassed) failed += 1;
  console.log(`${isPassed ? "PASS" : "FAIL"} ${name}`);
}

function taskOf({ id, title }: Sample): Task {
  const at = new Date().toISOString();
  const note = `Choose how long addresses are kept (${id}).`;
  return makeTask({ id, title, homeProjectId: SHOP, isChecked: true, createdAt: at, updatedAt: at, stage: "failed", needsPerson: note, failureReason: note, failureSummary: "Task đã dừng." });
}

function modelCallsFor({ title }: Sample): number {
  if (!existsSync(callLog)) return 0;
  const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { kind: string; title: string });
  return calls.filter((call) => call.kind === "card" && call.title === title).length;
}

const cardTextOf = (page: any, { id }: Sample): Promise<string> =>
  page.evaluate(`(() => {
    const card = document.querySelector('[data-task-id="${id}"]');
    return ["card-what", "card-todo"].map((name) => card?.querySelector('[data-testid="' + name + '"]')?.lastChild.textContent ?? "").join(" ").trim();
  })()`);

async function checkAll({ page, requests, restartDaemon }: any): Promise<void> {
  const appRequestsFor = ({ id }: Sample): number => requests.filter((request: any) => request.method === "summarizeTaskCard" && request.params.taskId === id).length;
  const countsText = (sample: Sample) => `app hỏi ${appRequestsFor(sample)} lần, model được gọi ${modelCallsFor(sample)} lần`;
  const printCards = async (moment: string): Promise<void> => {
    console.log(`\n--- ${moment}`);
    for (const sample of SAMPLES) console.log(`     ${sample.kind}: "${await cardTextOf(page, sample)}" (${countsText(sample)})`);
  };
  const isAsked = (sample: Sample, times: number) => appRequestsFor(sample) === times && modelCallsFor(sample) === times;

  try {
    await page.click("tab-tasks");
    await page.evaluate("window.isSamePage = true; window.hasBoardLeft = false; setInterval(() => { window.hasBoardLeft ||= !document.querySelector('[data-testid=\"task-item\"]'); }, 50); undefined");
    await waitUntil("the first summary", async () => (await cardTextOf(page, SUMMARIZED)) === SUMMARY, SUMMARY_WAIT_MS);
    await waitUntil("the failed and the pending summary to be asked", () => [FAILED, PENDING].every((sample) => modelCallsFor(sample) === 1), SUMMARY_WAIT_MS);
    await printCards("trước khi khởi động lại daemon");
    check("thẻ có tóm tắt lỗi và thẻ đang chờ hiện câu mẫu", (await cardTextOf(page, FAILED)) === TEMPLATE && (await cardTextOf(page, PENDING)) === TEMPLATE);
    await page.shoot("3-before-restart");

    await sleep(TWO_CLOCK_TICKS_MS);
    await printCards(`board mở thêm ${TWO_CLOCK_TICKS_MS / 1_000} giây, kết nối bình thường`);
    check("mỗi ghi chú chỉ được hỏi một lần", SAMPLES.every((sample) => isAsked(sample, 1)));

    await restartDaemon();
    console.log("\n     daemon đã khởi động lại, app đã kết nối lại");
    await waitUntil("the pending summary to be asked again", () => modelCallsFor(PENDING) === 2, SUMMARY_WAIT_MS);
    writeFileSync(releaseFile, "");
    await waitUntil("both summaries on their cards", async () => (await cardTextOf(page, FAILED)) === SUMMARY && (await cardTextOf(page, PENDING)) === SUMMARY, SUMMARY_WAIT_MS);
    await printCards("sau khi khởi động lại daemon");
    check("hai thẻ tự đổi sang câu tóm tắt", true);
    check("board không bị rời, trang không tải lại", await page.evaluate("window.isSamePage === true && window.hasBoardLeft === false"));
    await page.shoot("3-after-restart");

    await sleep(TWO_CLOCK_TICKS_MS);
    await printCards(`board mở thêm ${TWO_CLOCK_TICKS_MS / 1_000} giây sau khi kết nối lại`);
    check("ghi chú lỗi và đang chờ được hỏi đúng một lần mỗi kết nối, ghi chú đã có tóm tắt không bị hỏi lại", isAsked(SUMMARIZED, 1) && isAsked(FAILED, 2) && isAsked(PENDING, 2));
  } catch (error) {
    await printCards("lúc bị dừng");
    check(error instanceof Error ? error.message : String(error), false);
  } finally {
    writeFileSync(releaseFile, "");
  }
}

await buildAppWhenOutdated();
const environment = { AGENT_FLEET_CLAUDE: resolve(import.meta.dirname, "fake-summarizer.mjs"), AGENT_FLEET_FAKE_SUMMARY_LOG: callLog, AGENT_FLEET_FAKE_SUMMARY_RELEASE: releaseFile };
try {
  await withIsolatedApp({ name: "card-restart", projects: [{ id: SHOP, name: "shop" }], createState: () => ({ runs: [], tasks: SAMPLES.map(taskOf) }), environment, shotsDir, viewport: { width: 1280, height: 860 } } as any, checkAll);
} finally {
  writeFileSync(releaseFile, "");
  rmSync(work, { recursive: true, force: true });
}
console.log(`\nscreenshots in ${shotsDir}`);
console.log(failed === 0 ? "PASS" : `FAIL (${failed})`);
process.exit(failed === 0 ? 0 : 1);
