import { connect } from "node:net";
import { userInfo } from "node:os";
import { createInterface } from "node:readline";

export function resolvePipePath(env = process.env) {
  return env.AGENT_FLEET_PIPE ?? `\\\\.\\pipe\\agent-fleet-${userInfo().username}`;
}

export function requestDaemon(pipePath, method, params = {}) {
  return new Promise((resolve, reject) => {
    const socket = connect(pipePath);
    socket.once("error", reject);
    socket.once("connect", () => {
      createInterface({ input: socket }).on("line", (line) => {
        const message = JSON.parse(line);
        if (message.id !== 1) return;
        socket.destroy();
        if (message.ok) {
          resolve(message.result);
          return;
        }
        reject(new Error(`${method} failed: ${message.error}`));
      });
      socket.write(`${JSON.stringify({ id: 1, method, params })}\n`);
    });
  });
}

export async function isDaemonListening(pipePath) {
  try {
    await requestDaemon(pipePath, "listProjects");
    return true;
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ECONNREFUSED") return false;
    throw error;
  }
}
