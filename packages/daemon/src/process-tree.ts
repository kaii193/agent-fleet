import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { uptime } from "node:os";

const TASKKILL_PROCESS_NOT_FOUND_EXIT_CODE = 128;

function isProcessNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === TASKKILL_PROCESS_NOT_FOUND_EXIT_CODE;
}

function killWindowsProcessTree(pid: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (error) => {
      if (!error || isProcessNotFoundError(error)) {
        resolve();
        return;
      }
      reject(new Error(`taskkill failed for process tree ${pid}`, { cause: error }));
    });
  });
}

function killPosixProcess(pid: number): void {
  try {
    process.kill(pid, "SIGTERM");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
    throw error;
  }
}

export async function killProcessTree(pid: number): Promise<void> {
  if (process.platform === "win32") {
    await killWindowsProcessTree(pid);
    return;
  }
  killPosixProcess(pid);
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

function run(executable: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(executable, args, { windowsHide: true, timeout: 15_000 }, (error, stdout) => resolve(error ? "" : String(stdout).trim()));
  });
}

async function linuxStartedAt(pid: number): Promise<Date | null> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const startTicks = Number(fields[19]);
    const bootSeconds = Number(/^btime (\d+)$/m.exec(await readFile("/proc/stat", "utf8"))?.[1]);
    if (!Number.isFinite(startTicks) || !Number.isFinite(bootSeconds)) return null;
    const ticksPerSecond = Number(await run("getconf", ["CLK_TCK"])) || 100;
    return new Date((bootSeconds + startTicks / ticksPerSecond) * 1000);
  } catch {
    return null;
  }
}

function windowsStartTimeScript(pid: number): string {
  return [
    `$p = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    "if (-not $p) { exit }",
    "$t = $p.StartTime",
    `if (-not $t) { $t = (Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' -ErrorAction SilentlyContinue).CreationDate }`,
    "if ($t) { $t.ToUniversalTime().ToString('o') }",
  ].join("; ");
}

export function computerBootedAt(): Date {
  return new Date(Date.now() - uptime() * 1000);
}

// When the process with this number was started, or null when no such process is running. Used to
// tell an agent a crashed daemon left running from a later process that reuses its number.
export async function processStartedAt(pid: number): Promise<Date | null> {
  if (process.platform === "win32") {
    const output = await run("powershell", ["-NoProfile", "-NonInteractive", "-Command", windowsStartTimeScript(pid)]);
    const parsed = Date.parse(output);
    return output && Number.isFinite(parsed) ? new Date(parsed) : null;
  }
  if (process.platform === "linux") {
    const fromProc = await linuxStartedAt(pid);
    if (fromProc) return fromProc;
  }
  const output = await run("ps", ["-o", "lstart=", "-p", String(pid)]);
  const parsed = Date.parse(output);
  return output && Number.isFinite(parsed) ? new Date(parsed) : null;
}
