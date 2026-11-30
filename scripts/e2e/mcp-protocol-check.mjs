import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { userInfo } from "node:os";
import { resolve } from "node:path";

const SERVER_MAIN = resolve(import.meta.dirname, "..", "..", "packages", "mcp", "src", "main.ts");
const pipeName = process.argv[2];
if (!pipeName) throw new Error("Usage: node mcp-protocol-check.mjs <pipe name, e.g. agent-fleet-binding>");
const pipe = `\\\\.\\pipe\\${pipeName}-${userInfo().username}`;

const server = spawn("node", [SERVER_MAIN], { env: { ...process.env, AGENT_FLEET_PIPE: pipe }, stdio: ["pipe", "pipe", "inherit"] });
const pending = new Map();
createInterface({ input: server.stdout }).on("line", (line) => {
  const message = JSON.parse(line);
  pending.get(message.id)?.(message);
  pending.delete(message.id);
});
let nextId = 1;
const request = (method, params) =>
  new Promise((done) => {
    const id = nextId++;
    pending.set(id, done);
    server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
const callTool = async (name, args) => {
  const response = await request("tools/call", { name, arguments: args });
  if (response.error) return `JSON-RPC error ${response.error.code}: ${response.error.message}`;
  return `${response.result.isError ? "TOOL ERROR" : "ok"}: ${response.result.content[0].text.replace(/\s+/g, " ").slice(0, 220)}`;
};

const initialized = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "0" } });
console.log("initialize ->", JSON.stringify(initialized.result.protocolVersion), initialized.result.serverInfo.name);
const unknownVersion = await request("initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "check", version: "0" } });
console.log("initialize with unknown version ->", unknownVersion.result.protocolVersion);
server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
const tools = await request("tools/list", {});
console.log("tools ->", tools.result.tools.map((tool) => tool.name).join(", "));
console.log("ping ->", JSON.stringify((await request("ping", {})).result));
console.log("unknown method ->", (await request("resources/list", {})).error.code);
console.log("list_repositories ->", await callTool("list_repositories", {}));
console.log("create_task unknown repo ->", await callTool("create_task", { repository: "nope", title: "x", description: "y" }));
console.log("create_task missing title ->", await callTool("create_task", { repository: "fe" }));
console.log("create_task unknown workflow ->", await callTool("create_task", { repository: "fe", title: "x", description: "y", workflow: "nope" }));
console.log("get_task short id ->", await callTool("get_task", { task_id: "ab" }));
console.log("unknown tool ->", await callTool("delete_everything", {}));
server.stdin.end();
