import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { makeTask } from "../../packages/app/src/renderer/src/sample-task.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { createFakeRepository, FAKE_GH, openPullRequest, urlOf } from "./setup-gate-samples.ts";

const SHOP = "p-shop";
const VIEWPORT = { width: 1500, height: 1000 };
const FORM_VIEWPORT = { width: 1500, height: 1400 };
const ANIMATION_MS = 500;
const PLANNED = "Trang giỏ hàng";
const LANDED = "Bảng giá mới";
const AFTER_FINISH = "Nút thanh toán";
const AFTER_MERGE = "Thông báo đổi giá";
const CREATED = "Gửi email sau khi đổi giá";
const shotsDir = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-dependency-wait-shots-")));

interface Page {
  evaluate: (expression: string) => Promise<any>;
  exists: (testId: string) => Promise<boolean>;
  click: (testId: string) => Promise<void>;
  type: (testId: string, value: string) => Promise<void>;
  shoot: (name: string) => Promise<void>;
  resize: (width: number, height: number, theme: "light" | "dark") => Promise<void>;
}

interface AppSession {
  page: Page;
  daemon: (method: string, params?: object) => Promise<any>;
}

const results: boolean[] = [];
function check(name: string, passed: boolean, evidence: string): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name} — ${evidence}`);
}

function createState({ work }: { work: string }): object {
  const shop = createFakeRepository(join(work, "shop-github"), join(work, "shop"));
  openPullRequest(shop, 1, LANDED, "Bảng giá mới cho cửa hàng.");
  const at = new Date().toISOString();
  const sample = (id: string, title: string, overrides: Partial<Task>) => makeTask({ id, homeProjectId: SHOP, title, isChecked: true, createdAt: at, updatedAt: at, ...overrides });
  const steps = [{ role: "plan" as const, agentId: "planner", waitForApproval: true }, { role: "dev" as const, agentId: "dev", waitForApproval: false }];
  return {
    runs: [],
    repositorySettings: [{ projectId: SHOP, linkPaths: [], reviewRounds: 1, landing: "pr", targetBranch: "main", allowedTargetBranches: [], mergeMethod: "squash" }],
    tasks: [
      sample("planned", PLANNED, { stage: "awaiting-approval", steps, stepIndex: 0 }),
      sample("landed", LANDED, { stage: "done", landings: [{ projectId: SHOP, branch: "feat/pr-1", prUrl: urlOf(1), autoMerge: false, state: "open", note: null, openedAt: at, settledAt: null }] }),
      sample("after-finish", AFTER_FINISH, { stage: "backlog", dependsOn: ["planned"] }),
      sample("after-merge", AFTER_MERGE, { stage: "backlog", dependsOn: ["landed"], waitForMerge: true }),
    ],
  };
}

const lineOf = (page: Page, taskId: string): Promise<string | null> => page.evaluate(`document.querySelector('[data-task-id="${taskId}"] [data-testid="task-status-line"]')?.textContent ?? null`);

async function shootBoard(page: Page): Promise<void> {
  await page.click("tab-tasks");
  await waitUntil("both waiting cards", async () => (await lineOf(page, "after-finish"))?.includes("is finished") && (await lineOf(page, "after-merge"))?.includes("is merged"));
  const [finish, merge] = [await lineOf(page, "after-finish"), await lineOf(page, "after-merge")];
  const groups = await page.evaluate(`["after-finish", "after-merge"].map((id) => document.querySelector('[data-task-id="' + id + '"]').closest(".task-group").dataset.testid)`);
  await page.shoot("9-board-waiting");
  check("9. each waiting card says what it waits for", finish === `After ${PLANNED} is finished` && merge === `After ${LANDED} is merged` && groups.every((group: string) => group === "task-group-queued"), `"${finish}" | "${merge}" | ${JSON.stringify(groups)}`);
}

async function shootForm(page: Page, daemon: AppSession["daemon"]): Promise<void> {
  await page.resize(FORM_VIEWPORT.width, FORM_VIEWPORT.height, "light");
  await page.click("open-new-task");
  await waitUntil("the form", () => page.exists("task-earlier-list"));
  await page.type("task-title-input", CREATED);
  await page.type("task-description-input", "Khách nhận email khi giá thay đổi.");
  await page.click("task-earlier-landed");
  await waitUntil("the box to be usable", () => page.evaluate(`!document.querySelector('[data-testid="task-wait-for-merge"]').disabled`));
  await page.click("task-wait-for-merge");
  await page.click("task-hold");
  await sleep(ANIMATION_MS);
  const ticked = await page.evaluate(`["task-earlier-landed", "task-wait-for-merge"].map((id) => document.querySelector('[data-testid="' + id + '"]').checked)`);
  await page.shoot("10-new-task-form");
  await page.resize(FORM_VIEWPORT.width, FORM_VIEWPORT.height, "dark");
  await page.shoot("10-new-task-form-dark");
  await page.resize(FORM_VIEWPORT.width, FORM_VIEWPORT.height, "light");
  await page.click("create-task-button");
  const created = await waitUntil("the task to be saved", async () => ((await daemon("listTasks")) as Task[]).find((task) => task.title === CREATED));
  check("10. the form sends the earlier task and the merge choice", JSON.stringify(ticked) === "[true,true]" && created.dependsOn[0] === "landed" && created.waitForMerge, `ticked=${JSON.stringify(ticked)} saved: dependsOn=${JSON.stringify(created.dependsOn)} waitForMerge=${created.waitForMerge}`);
}

mkdirSync(shotsDir, { recursive: true });
await buildAppWhenOutdated();
await withIsolatedApp({ name: "dependency-wait", projects: [{ id: SHOP, name: "shop" }], createState, environment: { AGENT_FLEET_GH: FAKE_GH }, shotsDir, viewport: VIEWPORT }, async ({ page, daemon }: AppSession) => {
  await shootBoard(page);
  await shootForm(page, daemon);
});
console.log(`${results.filter(Boolean).length}/${results.length} checks passed; screenshots in ${shotsDir}`);
process.exit(results.includes(false) ? 1 : 0);
