import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [installerPath, ...args] = process.argv.slice(2);
const dataDir = process.env.AGENT_FLEET_DATA_DIR;
const logPath = process.env.AGENT_FLEET_FAKE_INSTALLER_LOG;
const daemonPid = Number(readFileSync(`${logPath}.daemon-pid`, "utf8"));
const hashOf = (path) => (existsSync(path) ? createHash("sha256").update(readFileSync(path)).digest("hex") : null);

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const newestBackup = readdirSync(dataDir)
  .filter((name) => /^state\.json\.before-update-.*-\d{17}\.bak$/.test(name))
  .sort((left, right) => left.slice(-21).localeCompare(right.slice(-21)))
  .at(-1);
appendFileSync(
  logPath,
  `${JSON.stringify({
    at: new Date().toISOString(),
    installerPath,
    args,
    isDaemonAlive: isAlive(daemonPid),
    stateHash: hashOf(join(dataDir, "state.json")),
    newestBackup,
    backupHash: newestBackup ? hashOf(join(dataDir, newestBackup)) : null,
  })}\n`,
);
