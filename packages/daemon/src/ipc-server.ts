import { createServer, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { DaemonMessage, DaemonNotification } from "@agent-fleet/shared";
import { z } from "zod";

export type RequestHandler = (params: unknown) => Promise<unknown>;
export type RequestHandlers = Readonly<Record<string, RequestHandler>>;

export interface IpcServer {
  broadcast(notification: DaemonNotification): void;
  close(): Promise<void>;
}

export class DaemonAlreadyRunningError extends Error {
  override name = "DaemonAlreadyRunningError";
}

const MAX_REQUEST_LINE_LENGTH = 1_000_000;
const UNKNOWN_REQUEST_ID = -1;

const requestSchema = z.object({ id: z.number().int(), method: z.string(), params: z.unknown() });

function sendMessage(socket: Socket, message: DaemonMessage): void {
  if (!socket.writable || socket.destroyed) return;
  socket.write(`${JSON.stringify(message)}\n`, (error) => {
    if (error) socket.destroy();
  });
}

function parseJson(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function answerRequestLine(line: string, handlers: RequestHandlers): Promise<DaemonMessage> {
  const json = parseJson(line);
  if (json === undefined) return { id: UNKNOWN_REQUEST_ID, ok: false, error: "Request is not valid JSON" };

  const request = requestSchema.safeParse(json);
  if (!request.success) return { id: UNKNOWN_REQUEST_ID, ok: false, error: "Request must have a numeric id and a method" };

  const { id, method, params } = request.data;
  const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
  if (!handler) return { id, ok: false, error: `Unknown method ${method}` };

  try {
    return { id, ok: true, result: await handler(params) };
  } catch (error) {
    return { id, ok: false, error: describeError(error) };
  }
}

function serveConnection(
  socket: Socket,
  handlers: RequestHandlers,
  clients: Set<Socket>,
  reportError: (message: string, error: unknown) => void,
): void {
  clients.add(socket);
  socket.on("close", () => clients.delete(socket));
  socket.on("error", () => socket.destroy());

  const lines = createInterface({ input: socket, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (line.length > MAX_REQUEST_LINE_LENGTH) {
      sendMessage(socket, { id: UNKNOWN_REQUEST_ID, ok: false, error: "Request is too large" });
      socket.destroy();
      return;
    }
    answerRequestLine(line, handlers)
      .then((message) => sendMessage(socket, message))
      .catch((error: unknown) => reportError("Failed to answer IPC request", error));
  });
}

function isAddressInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

export function startIpcServer(
  pipePath: string,
  handlers: RequestHandlers,
  reportError: (message: string, error: unknown) => void,
): Promise<IpcServer> {
  const clients = new Set<Socket>();
  const server = createServer((socket) => serveConnection(socket, handlers, clients, reportError));

  const ipcServer: IpcServer = {
    broadcast(notification) {
      for (const client of clients) sendMessage(client, notification);
    },
    close() {
      for (const client of clients) client.destroy();
      return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };

  return new Promise((resolve, reject) => {
    server.once("error", (error) => {
      if (isAddressInUse(error)) {
        reject(new DaemonAlreadyRunningError(`Another agent-fleet daemon is already listening on ${pipePath}`));
        return;
      }
      reject(error);
    });
    server.listen(pipePath, () => {
      server.on("error", (error) => reportError("IPC server error", error));
      resolve(ipcServer);
    });
  });
}
