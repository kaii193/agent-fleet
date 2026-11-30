import { randomUUID } from "node:crypto";
import { connect, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { DaemonMessage } from "@agent-fleet/shared";
import { afterEach, describe, expect, it } from "vitest";
import { DaemonAlreadyRunningError, startIpcServer, type IpcServer, type RequestHandlers } from "../src/ipc-server.ts";

const HANDLERS: RequestHandlers = {
  echo: async (params) => params,
  explode: async () => {
    throw new Error("handler failed");
  },
};

const openServers: IpcServer[] = [];
const openSockets: Socket[] = [];

afterEach(async () => {
  for (const socket of openSockets.splice(0)) socket.destroy();
  await Promise.all(openServers.splice(0).map((server) => server.close()));
});

function uniquePipePath(): string {
  return `\\\\.\\pipe\\agent-fleet-test-${randomUUID()}`;
}

async function startServer(pipePath: string): Promise<IpcServer> {
  const server = await startIpcServer(pipePath, HANDLERS, () => undefined);
  openServers.push(server);
  return server;
}

async function connectClient(pipePath: string) {
  const socket = connect(pipePath);
  openSockets.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const received: DaemonMessage[] = [];
  const waiters: Array<() => void> = [];
  createInterface({ input: socket }).on("line", (line) => {
    received.push(JSON.parse(line) as DaemonMessage);
    for (const wake of waiters.splice(0)) wake();
  });

  const nextMessage = async (): Promise<DaemonMessage> => {
    while (received.length === 0) await new Promise<void>((resolve) => waiters.push(resolve));
    return received.shift() as DaemonMessage;
  };
  const sendLine = (line: string) => socket.write(`${line}\n`);
  return { nextMessage, sendLine };
}

describe("IPC server over a named pipe", () => {
  it("answers a request with the handler result and the same id", async () => {
    const pipePath = uniquePipePath();
    await startServer(pipePath);
    const client = await connectClient(pipePath);

    client.sendLine(JSON.stringify({ id: 7, method: "echo", params: { hello: "world" } }));

    expect(await client.nextMessage()).toEqual({ id: 7, ok: true, result: { hello: "world" } });
  });

  it("returns the handler error message", async () => {
    const pipePath = uniquePipePath();
    await startServer(pipePath);
    const client = await connectClient(pipePath);

    client.sendLine(JSON.stringify({ id: 1, method: "explode", params: {} }));

    expect(await client.nextMessage()).toEqual({ id: 1, ok: false, error: "handler failed" });
  });

  it("rejects unknown methods, including inherited object properties", async () => {
    const pipePath = uniquePipePath();
    await startServer(pipePath);
    const client = await connectClient(pipePath);

    client.sendLine(JSON.stringify({ id: 2, method: "toString", params: {} }));

    expect(await client.nextMessage()).toEqual({ id: 2, ok: false, error: "Unknown method toString" });
  });

  it("rejects malformed JSON and requests without an id", async () => {
    const pipePath = uniquePipePath();
    await startServer(pipePath);
    const client = await connectClient(pipePath);

    client.sendLine("{nope");
    client.sendLine(JSON.stringify({ method: "echo" }));

    expect(await client.nextMessage()).toMatchObject({ ok: false, error: "Request is not valid JSON" });
    expect(await client.nextMessage()).toMatchObject({ ok: false, error: "Request must have a numeric id and a method" });
  });

  it("broadcasts notifications to every connected client", async () => {
    const pipePath = uniquePipePath();
    const server = await startServer(pipePath);
    const first = await connectClient(pipePath);
    const second = await connectClient(pipePath);
    first.sendLine(JSON.stringify({ id: 1, method: "echo", params: null }));
    second.sendLine(JSON.stringify({ id: 1, method: "echo", params: null }));
    await first.nextMessage();
    await second.nextMessage();

    server.broadcast({ notification: "run-event", runId: "r1", event: { kind: "assistant-text", text: "hi" } });

    const expected = { notification: "run-event", runId: "r1", event: { kind: "assistant-text", text: "hi" } };
    expect(await first.nextMessage()).toEqual(expected);
    expect(await second.nextMessage()).toEqual(expected);
  });

  it("refuses to start a second server on the same pipe", async () => {
    const pipePath = uniquePipePath();
    await startServer(pipePath);

    await expect(startIpcServer(pipePath, HANDLERS, () => undefined)).rejects.toThrow(DaemonAlreadyRunningError);
  });
});
