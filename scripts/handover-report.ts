// Counts the tasks that wait for a person after they were handed over to the agents, by reason.
// Only the allowed reasons may appear; any other is a broken promise (criterion N1 in
// docs/design/phase-3-finish-or-stop.md). Exits 1 when there is one.
// Run: node scripts/handover-report.ts [path/to/state.json]
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Task } from "@agent-fleet/shared";
import { personWaitOf } from "../packages/shared/src/handover.ts";

const dataDir = process.env.AGENT_FLEET_DATA_DIR ?? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "agent-fleet");
const statePath = process.argv[2] ?? join(dataDir, "state.json");
if (!existsSync(statePath)) {
  console.error(`No state file at ${statePath}. Pass its path, or set AGENT_FLEET_DATA_DIR.`);
  process.exit(2);
}

interface State {
  tasks?: Task[];
  workerSettings?: Array<{ id: string; isEnabled: boolean; mode: "merge" | "shadow" }>;
}
const state = JSON.parse(readFileSync(statePath, "utf8")) as State;
const rescuer = state.workerSettings?.find((worker) => worker.id === "task-rescuer");
const rescuerActs = rescuer ? rescuer.isEnabled && rescuer.mode === "merge" : true;
const tasks = (state.tasks ?? []).filter((task) => !task.archivedAt);

const waits = tasks.flatMap((task) => {
  const found = personWaitOf({ ...task, devRunIds: task.devRunIds ?? [], spent: task.spent ?? { rounds: 0, runs: 0, costUsd: 0, activeMs: 0, granted: 0 } }, rescuerActs);
  return found ? [{ task, ...found }] : [];
});
const handedOver = tasks.filter((task) => (task.devRunIds ?? []).length > 0);
const broken = waits.filter((item) => !item.allowed);

console.log(`Tasks handed over to the agents: ${handedOver.length}`);
console.log(`Waiting for a person: ${waits.length} (${waits.length - broken.length} for an allowed reason, ${broken.length} not)`);
const byCode = new Map<string, number>();
for (const item of waits) byCode.set(`${item.code}${item.allowed ? "" : " (NOT allowed)"}`, (byCode.get(`${item.code}${item.allowed ? "" : " (NOT allowed)"}`) ?? 0) + 1);
for (const [code, count] of [...byCode].sort()) console.log(`  ${code}: ${count}`);
if (broken.length > 0) {
  console.log("\nWaiting for a person after handover, for a reason not allowed:");
  for (const item of broken) console.log(`- ${item.task.id.slice(0, 8)} ${item.task.title} [${item.code}] ${item.reason.slice(0, 160)}`);
}
process.exit(broken.length > 0 ? 1 : 0);
