import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { makeClosure, makeLanding, makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";
import { agentEnvironment, createAgentControl, createState } from "../lib/update-fixture.mjs";
import { createFakeRepository } from "./setup-gate-samples.ts";

const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-blocked-dependency-shots-")));
const VIEWPORT = { width: 1500, height: 950 };
const START_TIMEOUT_MS = 90_000;
const TODO = "Sửa phụ thuộc hoặc xoá task này.";
const REJECTED_NAME = "Thêm giỏ hàng";
const CLOSED_NAME = "Sửa trang thống kê doanh thu theo từng cửa hàng và từng nhân viên";
const AFTER_REJECTED = "Gửi hoá đơn qua email";
const AFTER_CLOSED = "Xuất báo cáo cuối tháng";

interface Place {
  column: string | null;
  group: string | null;
  what: string | null;
  todo: string | null;
}

const sample = (id: string, title: string, overrides: Partial<Task>): Task =>
  makeTask({ id, title, homeProjectId: "shop", description: `Change the shop.\n\nDone when:\n- ${title} is written`, mode: { kind: "workflow", workflowId: "quick" }, risk: "low", isChecked: true, ...overrides });
const held = { stage: "on-hold", isHeld: true } as const;
const TASKS = [
  sample("rejected", REJECTED_NAME, { stage: "rejected" }),
  sample("closed", CLOSED_NAME, { stage: "not-needed", closure: makeClosure({ kind: "pull-request-closed", closedBy: "agent-fleet" }) }),
  sample("after-rejected", AFTER_REJECTED, { stage: "backlog", dependsOn: ["rejected"] }),
  sample("after-closed", AFTER_CLOSED, { ...held, dependsOn: ["closed"] }),
  sample("held", "Đổi màu nút đặt hàng", held),
  sample("done", "Sửa lỗi chính tả trang chủ", { stage: "done", landings: [{ ...makeLanding("merged"), projectId: "shop" }] }),
  sample("elsewhere", "Thêm bản đồ cửa hàng", { stage: "not-needed", closure: makeClosure({ kind: "done-elsewhere" }) }),
  sample("after-held", "Chờ task chưa xong", { stage: "backlog", dependsOn: ["held"] }),
  sample("after-done", "Chờ task đã xong", { ...held, dependsOn: ["done"] }),
  sample("after-elsewhere", "Chờ task đã làm ở nơi khác", { ...held, dependsOn: ["elsewhere"] }),
];
const CONTROLS = ["after-held", "after-done", "after-elsewhere"];
const BLOCKED = ["after-rejected", "after-closed"];

const results: boolean[] = [];
function check(name: string, passed: boolean, detail: string): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name} — ${detail}`);
}

const placeOf = (page: any, id: string): Promise<Place> =>
  page.evaluate(`(() => {
    const card = document.querySelector('[data-testid="task-item"][data-task-id="${id}"]');
    const own = (testId) => {
      const copy = card?.querySelector('[data-testid="' + testId + '"]')?.cloneNode(true);
      copy?.querySelectorAll(".visually-hidden, [aria-hidden]").forEach((part) => part.remove());
      return copy?.textContent ?? null;
    };
    return {
      column: card?.closest('[data-testid^="task-column-"]')?.dataset.testid.replace("task-column-", "") ?? null,
      group: card?.closest(".task-group")?.querySelector("h3")?.textContent ?? null,
      what: own("card-what"),
      todo: own("card-todo"),
    };
  })()`);

const countOf = (page: any): Promise<string> => page.evaluate(`[...document.querySelectorAll("b")].map((count) => count.parentElement.textContent.trim()).find((text) => /things? needs? you/.test(text)) ?? "0 things need you"`);

const describe = ({ column, group, what, todo }: Place): string => `column "${column}", group "${group}"${what === null ? "" : `, card "${what}" → "${todo}"`}`;

async function checkBlocked(page: any): Promise<void> {
  const rejected = await placeOf(page, "after-rejected");
  const closed = await placeOf(page, "after-closed");
  const isNeedingYou = ({ column, group, todo }: Place) => column === "needs-you" && group === "Decide or approve" && todo === TODO;
  check("1 a Queued task that waits for a rejected task needs you", isNeedingYou(rejected) && rejected.what === `Chờ “${REJECTED_NAME}” đã bị từ chối.`, describe(rejected));
  check("2 an On hold task that waits for a closed task needs you", isNeedingYou(closed) && closed.what !== null && /^Chờ “Sửa trang .*…” đã bị đóng\.$/.test(closed.what), describe(closed));
  const count = await countOf(page);
  check("1, 2 the header counts exactly these two", count === "2 things need you", count);
  for (const id of CONTROLS) {
    const place = await placeOf(page, id);
    check(`3 "${TASKS.find((task) => task.id === id)?.title}" stays in Waiting`, place.column === "waiting" && place.what === null, describe(place));
  }
  await page.shoot("board-blocked");
}

async function checkDetail(page: any): Promise<void> {
  await page.evaluate(`document.querySelector('[data-task-id="after-rejected"]').click()`);
  await waitUntil("the task", () => page.exists("task-needs-you"));
  const action = await page.text("needs-person");
  const whole = await page.text("task-detail");
  check("1 the open task says why it never starts, and nothing else", action.includes(`“${REJECTED_NAME}” đã bị từ chối`) && !/is finished|picks it up/.test(whole), action);
  await page.shoot("detail-blocked");
  await page.press("Escape", 27);
  await waitUntil("the task to close", async () => !(await page.exists("task-detail")));
}

async function checkRemoved(page: any, daemon: (method: string, params?: object) => Promise<any>, agents: { startsOf: (title: string) => number }): Promise<void> {
  const taskOf = async (id: string): Promise<Task> => (await daemon("listTasks")).find((task: Task) => task.id === id);
  const startsNow = () => `"${AFTER_REJECTED}": ${agents.startsOf(AFTER_REJECTED)}, "${AFTER_CLOSED}": ${agents.startsOf(AFTER_CLOSED)}`;
  console.log(`     before: ${await countOf(page)}; agent starts ${startsNow()}`);
  for (const id of BLOCKED) console.log(`     before: ${id} in ${describe(await placeOf(page, id))}`);
  check("4 no agent started a blocked task", agents.startsOf(AFTER_REJECTED) + agents.startsOf(AFTER_CLOSED) === 0, startsNow());
  for (const id of BLOCKED) {
    const { title, description, goal, acceptance, mode, priority, risk, waitForMerge, targetBranch, parentId, integrationBranch } = await taskOf(id);
    await daemon("updateTask", { taskId: id, draft: { title, description, goal, acceptance, mode, priority, risk, waitForMerge, targetBranch, parentId, integrationBranch, dependsOn: [] } });
  }
  await waitUntil("the count to fall", async () => (await countOf(page)).startsWith("0 "));
  await waitUntil("the held task to be checked", async () => (await taskOf("after-closed")).isChecked, START_TIMEOUT_MS);
  const places = await Promise.all(BLOCKED.map((id) => placeOf(page, id)));
  check("4 without the dependency both cards leave Needs you and the count falls from 2 to 0", places.every(({ column }) => column !== null && column !== "needs-you"), `${await countOf(page)}; ${places.map((place, index) => `${BLOCKED[index]} in ${describe(place)}`).join("; ")}`);
  await page.shoot("board-after-edit");
  await daemon("startTasks", { taskIds: ["after-closed"] });
  await waitUntil("the fake agent to start both tasks", () => agents.startsOf(AFTER_REJECTED) > 0 && agents.startsOf(AFTER_CLOSED) > 0, START_TIMEOUT_MS).catch((error: Error) => console.log(`     ${error.message}`));
  check("4 the agent starts both tasks", agents.startsOf(AFTER_REJECTED) === 1 && agents.startsOf(AFTER_CLOSED) === 1, `agent starts ${startsNow()}`);
  await waitUntil("both cards in Agents working", async () => (await Promise.all(BLOCKED.map((id) => placeOf(page, id)))).every(({ column }) => column === "working")).catch(() => undefined);
  for (const id of BLOCKED) {
    const place = await placeOf(page, id);
    check(`4 ${id} is being worked on`, place.column === "working", `stage ${(await taskOf(id)).stage}, ${describe(place)}`);
  }
}

const agentWork = mkdtempSync(join(tmpdir(), "agent-fleet-blocked-dependency-agent-"));
try {
  await buildAppWhenOutdated();
  const agents = createAgentControl(agentWork);
  const createShop = ({ work, dataDir, projects }: { work: string; dataDir: string; projects: { repoPath: string }[] }) => {
    createFakeRepository(join(work, "fake-github"), projects[0]?.repoPath ?? "");
    for (const { id } of TASKS) mkdirSync(join(dataDir, "tasks", id), { recursive: true });
    return { ...createState(projects), tasks: TASKS };
  };
  const options = { name: "blocked-dependency", projects: [{ id: "shop", name: "shop" }], createState: createShop, environment: agentEnvironment(agentWork), shotsDir: SHOTS, viewport: VIEWPORT };
  await withIsolatedApp(options as any, async ({ page, daemon }: any) => {
    await page.click("tab-tasks");
    await waitUntil("the board", () => page.exists("task-column-needs-you"));
    await checkBlocked(page);
    await checkDetail(page);
    await checkRemoved(page, daemon, agents);
  });
} catch (error) {
  check("the check runs to its end", false, error instanceof Error ? (error.stack ?? error.message) : String(error));
} finally {
  await deleteTemporaryFolder(agentWork);
}
console.log(`Screenshots in ${SHOTS}`);
console.log(`${results.filter(Boolean).length}/${results.length} checks passed`);
console.log(results.every(Boolean) ? "PASS" : "FAIL");
process.exit(results.every(Boolean) ? 0 : 1);
