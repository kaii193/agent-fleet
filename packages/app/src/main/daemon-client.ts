import { connect, type Socket } from "node:net";
import { createInterface } from "node:readline";
import type { DaemonMethodName, DaemonNotification } from "@agent-fleet/shared";
import { z } from "zod";

export class DaemonRequestError extends Error {
  override name = "DaemonRequestError";
}

export class DaemonDisconnectedError extends Error {
  override name = "DaemonDisconnectedError";
}

interface PendingRequest {
  resolve: (result: unknown) => void;
  reject: (error: Error) => void;
}

const responseSchema = z.union([
  z.object({ id: z.number(), ok: z.literal(true), result: z.unknown() }),
  z.object({ id: z.number(), ok: z.literal(false), error: z.string() }),
]);

const NOTIFICATION_NAMES: Record<DaemonNotification["notification"], true> = { "run-updated": true, "run-event": true, "task-updated": true, "task-deleted": true, "pull-request-reviews-updated": true };
const notificationSchema = z.object({ notification: z.string().refine((name) => Object.hasOwn(NOTIFICATION_NAMES, name)) }).loose();

export interface DaemonClientCallbacks {
  onNotification: (notification: DaemonNotification) => void;
  onDisconnected: (client: DaemonClient) => void;
  onProtocolError: (message: string) => void;
}

function parseJsonOrUndefined(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function isNotificationShaped(value: unknown): value is DaemonNotification {
  return notificationSchema.safeParse(value).success;
}

export class DaemonClient {
  private readonly socket: Socket;
  private readonly callbacks: DaemonClientCallbacks;
  private readonly pending = new Map<number, PendingRequest>();
  private nextRequestId = 1;

  private constructor(socket: Socket, callbacks: DaemonClientCallbacks) {
    this.socket = socket;
    this.callbacks = callbacks;
    createInterface({ input: socket, crlfDelay: Infinity }).on("line", (line) => this.handleLine(line));
    socket.on("close", () => this.handleClose());
    socket.on("error", () => socket.destroy());
  }

  static connect(pipePath: string, callbacks: DaemonClientCallbacks): Promise<DaemonClient> {
    return new Promise((resolve, reject) => {
      const socket = connect(pipePath);
      socket.once("error", reject);
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve(new DaemonClient(socket, callbacks));
      });
    });
  }

  request(method: DaemonMethodName, params: unknown): Promise<unknown> {
    if (this.socket.destroyed) return Promise.reject(new DaemonDisconnectedError("Not connected to the agent-fleet daemon"));
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  }

  close(): void {
    this.socket.destroy();
  }

  private handleLine(line: string): void {
    const message = parseJsonOrUndefined(line);
    if (message === undefined) {
      this.callbacks.onProtocolError(`Daemon sent a line that is not JSON: ${line.slice(0, 200)}`);
      return;
    }
    if (isNotificationShaped(message)) {
      this.callbacks.onNotification(message);
      return;
    }

    const response = responseSchema.safeParse(message);
    if (!response.success) {
      this.callbacks.onProtocolError(`Unexpected message from daemon: ${line.slice(0, 200)}`);
      return;
    }

    const pending = this.pending.get(response.data.id);
    if (!pending) return;
    this.pending.delete(response.data.id);
    if (response.data.ok) {
      pending.resolve(response.data.result);
      return;
    }
    pending.reject(new DaemonRequestError(response.data.error));
  }

  private handleClose(): void {
    for (const pending of this.pending.values()) {
      pending.reject(new DaemonDisconnectedError("The agent-fleet daemon connection closed"));
    }
    this.pending.clear();
    this.callbacks.onDisconnected(this);
  }
}
