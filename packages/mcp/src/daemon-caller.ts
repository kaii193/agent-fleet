import { connect } from "node:net";
import { createInterface } from "node:readline";
import type { DaemonMethodName, DaemonMethods, DaemonResponse } from "@agent-fleet/shared";

export class DaemonUnavailableError extends Error {
  override name = "DaemonUnavailableError";
}

export class DaemonRequestError extends Error {
  override name = "DaemonRequestError";
}

export type CallDaemon = <Method extends DaemonMethodName>(method: Method, params: DaemonMethods[Method]["params"]) => Promise<DaemonMethods[Method]["result"]>;

const REQUEST_ID = 1;
const UNREACHABLE_ERROR_CODES = new Set(["ENOENT", "ECONNREFUSED", "EPIPE"]);
const NOT_RUNNING_MESSAGE = "The Agent Fleet daemon is not running. Start the Agent Fleet app (it starts the daemon), then try again.";

function isUnreachable(error: unknown): boolean {
  return error instanceof Error && "code" in error && typeof error.code === "string" && UNREACHABLE_ERROR_CODES.has(error.code);
}

function isResponseTo(message: unknown): message is DaemonResponse {
  return typeof message === "object" && message !== null && "id" in message && message.id === REQUEST_ID && "ok" in message;
}

export function createDaemonCaller(pipePath: string): CallDaemon {
  return <Method extends DaemonMethodName>(method: Method, params: DaemonMethods[Method]["params"]) =>
    new Promise<DaemonMethods[Method]["result"]>((resolve, reject) => {
      let isSettled = false;
      const socket = connect(pipePath);
      const settle = (finish: () => void) => {
        if (isSettled) return;
        isSettled = true;
        socket.destroy();
        finish();
      };

      socket.once("error", (error) => settle(() => reject(isUnreachable(error) ? new DaemonUnavailableError(NOT_RUNNING_MESSAGE) : error)));
      socket.once("close", () => settle(() => reject(new DaemonUnavailableError(`The daemon closed the connection before answering ${method}`))));
      socket.once("connect", () => {
        createInterface({ input: socket }).on("line", (line) => {
          const message: unknown = JSON.parse(line);
          if (!isResponseTo(message)) return;
          if (!message.ok) {
            settle(() => reject(new DaemonRequestError(message.error)));
            return;
          }
          // The daemon is our own process speaking the shared protocol, which types each method's result.
          settle(() => resolve(message.result as DaemonMethods[Method]["result"]));
        });
        socket.write(`${JSON.stringify({ id: REQUEST_ID, method, params })}\n`);
      });
    });
}
