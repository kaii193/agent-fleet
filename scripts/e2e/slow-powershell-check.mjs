import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const VITEST = join(ROOT, "node_modules", "vitest", "vitest.mjs");
const TEST_FILE = "packages/daemon/test/orchestrator.test.ts";
const ANSWER_DELAY_MS = 8_000;
const CONTROL_TIMEOUT_MS = 60_000;
const TEST_FILE_TIMEOUT_MS = 180_000;
// An .exe, because execFile("powershell") without a shell finds neither a .cmd nor a .ps1.
const SLOW_POWERSHELL_SOURCE = `
public static class SlowPowerShell {
  public static int Main() {
    System.IO.File.AppendAllText(System.Environment.GetEnvironmentVariable("SLOW_POWERSHELL_LOG"), "call\\n");
    System.Threading.Thread.Sleep(${ANSWER_DELAY_MS});
    System.Console.WriteLine("scan-complete");
    return 0;
  }
}`;
const BUILD_COMMAND = "Add-Type -TypeDefinition $env:SLOW_POWERSHELL_SOURCE -OutputAssembly $env:SLOW_POWERSHELL_EXE -OutputType ConsoleApplication";
const CONTROL_CALL = `require("node:child_process").execFile("powershell", ["-NoProfile"], (error, stdout) => { if (error) throw error; process.stdout.write(stdout); });`;

const results = [];
function check(name, passed, detail) {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name} — ${detail}`);
}

function buildSlowPowerShell(folder) {
  const env = { ...process.env, SLOW_POWERSHELL_SOURCE, SLOW_POWERSHELL_EXE: join(folder, "powershell.exe") };
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", BUILD_COMMAND], { env, stdio: "inherit", windowsHide: true });
}

function environmentWithFirstOnPath(folder, callLog) {
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  return { ...process.env, [pathKey]: [folder, process.env[pathKey]].filter(Boolean).join(delimiter), SLOW_POWERSHELL_LOG: callLog };
}

function runNode(args, env, timeout) {
  const startedAt = Date.now();
  const { status, stdout, stderr, error } = spawnSync(process.execPath, args, { cwd: ROOT, env, encoding: "utf8", timeout, windowsHide: true });
  return { status, output: `${stdout ?? ""}${stderr ?? ""}${error ? `${error.message}\n` : ""}`, durationMs: Date.now() - startedAt };
}

function countCalls(callLog) {
  return existsSync(callLog) ? readFileSync(callLog, "utf8").split("\n").filter(Boolean).length : 0;
}

if (process.platform !== "win32") {
  console.log("FAIL this check needs Windows: only there the daemon looks for processes with PowerShell");
  process.exit(1);
}

const folder = mkdtempSync(join(tmpdir(), "agent-fleet-slow-powershell-"));
try {
  const callLog = join(folder, "calls.log");
  buildSlowPowerShell(folder);
  const env = environmentWithFirstOnPath(folder, callLog);

  const control = runNode(["-e", CONTROL_CALL], env, CONTROL_TIMEOUT_MS);
  const controlCalls = countCalls(callLog);
  const isSlowOneFound = control.status === 0 && controlCalls === 1 && control.durationMs >= ANSWER_DELAY_MS;
  check("the slow PowerShell is the one that is found", isSlowOneFound, `${controlCalls} call, answered after ${control.durationMs} ms${control.status === 0 ? "" : `: ${control.output.trim()}`}`);
  await rm(callLog, { force: true });

  const tests = runNode([VITEST, "run", "--reporter=verbose", TEST_FILE], env, TEST_FILE_TIMEOUT_MS);
  console.log(tests.output);
  check(`${TEST_FILE} passes with vitest's own time limit`, tests.status === 0, `exit code ${tests.status}, ${tests.durationMs} ms`);
  const testCalls = countCalls(callLog);
  check(`${TEST_FILE} never calls PowerShell`, testCalls === 0, `${testCalls} calls`);
} finally {
  await deleteTemporaryFolder(folder);
}

const passedCount = results.filter(Boolean).length;
console.log(`${passedCount}/${results.length} checks passed`);
process.exitCode = passedCount === results.length ? 0 : 1;
