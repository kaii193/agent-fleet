import { execFile } from "node:child_process";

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
