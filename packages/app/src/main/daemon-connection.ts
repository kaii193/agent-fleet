import { spawn } from "node:child_process";
import { DaemonClient, type DaemonClientCallbacks } from "./daemon-client";

const CONNECT_RETRY_INTERVAL_MS = 300;
const CONNECT_TIMEOUT_MS = 15_000;

export class DaemonUnavailableError extends Error {
  override name = "DaemonUnavailableError";
}

function isDaemonNotListening(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ECONNREFUSED");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

const DAEMON_ENTRY_ENV_VAR = "AGENT_FLEET_DAEMON_ENTRY";
const START_DAEMON_WITHOUT_INHERITED_HANDLES = [
  "$ErrorActionPreference = 'Stop'",
  `Start-Process -FilePath node -ArgumentList ('"' + $env:${DAEMON_ENTRY_ENV_VAR} + '"') -WindowStyle Hidden`,
].join("; ");

export function launchDetachedDaemon(daemonEntryPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const launcher = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", START_DAEMON_WITHOUT_INHERITED_HANDLES],
      { stdio: "ignore", windowsHide: true, env: { ...process.env, [DAEMON_ENTRY_ENV_VAR]: daemonEntryPath } },
    );
    launcher.once("error", (error) => reject(new DaemonUnavailableError(`Could not run the daemon launcher: ${error.message}`)));
    launcher.once("exit", (exitCode) => {
      if (exitCode === 0) {
        resolve();
        return;
      }
      reject(new DaemonUnavailableError(`The daemon launcher exited with code ${exitCode}; is node on PATH?`));
    });
  });
}

async function connectWithRetry(pipePath: string, callbacks: DaemonClientCallbacks): Promise<DaemonClient> {
  const deadline = Date.now() + CONNECT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      return await DaemonClient.connect(pipePath, callbacks);
    } catch (error) {
      if (!isDaemonNotListening(error)) throw error;
      await delay(CONNECT_RETRY_INTERVAL_MS);
    }
  }
  throw new DaemonUnavailableError(`The daemon did not start listening on ${pipePath} within ${CONNECT_TIMEOUT_MS} ms`);
}

export async function connectWhenListening(pipePath: string, callbacks: DaemonClientCallbacks): Promise<DaemonClient | null> {
  try {
    return await DaemonClient.connect(pipePath, callbacks);
  } catch (error) {
    if (isDaemonNotListening(error)) return null;
    throw error;
  }
}

export async function isDaemonListening(pipePath: string): Promise<boolean> {
  const client = await connectWhenListening(pipePath, { onNotification: () => undefined, onDisconnected: () => undefined, onProtocolError: () => undefined });
  client?.close();
  return client !== null;
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && "code" in error && error.code === "ESRCH");
  }
}

export async function connectOrLaunchDaemon(
  pipePath: string,
  daemonEntryPath: string,
  callbacks: DaemonClientCallbacks,
): Promise<DaemonClient> {
  const running = await connectWhenListening(pipePath, callbacks);
  if (running) return running;
  await launchDetachedDaemon(daemonEntryPath);
  return connectWithRetry(pipePath, callbacks);
}
