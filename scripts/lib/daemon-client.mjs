import { connect } from "node:net";
import { userInfo } from "node:os";
import { createInterface } from "node:readline";

export function resolvePipePath(env = process.env) {
  return env.AGENT_FLEET_PIPE ?? `\\\\.\\pipe\\agent-fleet-${userInfo().username}`;
}

export class DaemonClosedConnectionError extends Error {
  name = "DaemonClosedConnectionError";
}

export function requestDaemon(pipePath, method, params = {}) {
  return new Promise((resolve, reject) => {
    let isSettled = false;
    const settle = (finish, value) => {
      if (isSettled) return;
      isSettled = true;
      socket.destroy();
      finish(value);
    };
    const socket = connect(pipePath);
    socket.once("error", (error) => settle(reject, error));
    socket.once("close", () => settle(reject, new DaemonClosedConnectionError(`The daemon closed the connection before answering ${method}`)));
    socket.once("connect", () => {
      createInterface({ input: socket }).on("line", (line) => {
        const message = JSON.parse(line);
        if (message.id !== 1) return;
        if (message.ok) {
          settle(resolve, message.result);
          return;
        }
        settle(reject, new Error(`${method} failed: ${message.error}`));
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
    if (error instanceof DaemonClosedConnectionError) return false;
    if (error.code === "ENOENT" || error.code === "ECONNREFUSED") return false;
    throw error;
  }
}
