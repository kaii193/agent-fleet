import { userInfo } from "node:os";
import { createInterface } from "node:readline";
import { buildDaemonPipePath } from "@agent-fleet/shared";
import { createDaemonCaller } from "./daemon-caller.ts";
import { McpServer } from "./server.ts";
import { TOOLS } from "./tools.ts";

const reportError = (message: string, error: unknown) => {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`agent-fleet-mcp: ${message}: ${detail}\n`);
};

const pipePath = process.env.AGENT_FLEET_PIPE ?? buildDaemonPipePath(userInfo().username);
const server = new McpServer(TOOLS, createDaemonCaller(pipePath), reportError);

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  server
    .handleLine(line)
    .then((response) => {
      if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
    })
    .catch((error: unknown) => reportError("Could not handle a message", error));
});
