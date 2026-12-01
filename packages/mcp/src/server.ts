import { DaemonRequestError, DaemonUnavailableError, type CallDaemon } from "./daemon-caller.ts";
import { ToolInputError, type McpTool } from "./tools.ts";

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "agent-fleet", title: "Agent Fleet", version: "0.1.0" };
const INSTRUCTIONS =
  "Agent Fleet runs a local team of Claude Code agents (plan → develop → review) in isolated git worktrees. Before writing tasks, call get_task_writing_guide and follow it. Use create_task to hand it work, get_task and get_sweep_report to follow it. People approve plans and reviews in the Agent Fleet app.";

const JSON_RPC_ERRORS = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
} as const;

type JsonRpcId = string | number;
type JsonRpcResponse = { jsonrpc: "2.0"; id: JsonRpcId | null } & ({ result: unknown } | { error: { code: number; message: string } });

interface IncomingMessage {
  id?: JsonRpcId;
  method: string;
  params?: unknown;
}

function isIncomingMessage(value: unknown): value is IncomingMessage {
  return typeof value === "object" && value !== null && "method" in value && typeof value.method === "string";
}

function readField(params: unknown, field: string): unknown {
  return typeof params === "object" && params !== null ? Reflect.get(params, field) : undefined;
}

function success(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function failure(id: JsonRpcId | null, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function isExpectedToolError(error: unknown): error is Error {
  return error instanceof ToolInputError || error instanceof DaemonUnavailableError || error instanceof DaemonRequestError;
}

export class McpServer {
  private readonly tools: ReadonlyMap<string, McpTool>;
  private readonly daemon: CallDaemon;
  private readonly reportError: (message: string, error: unknown) => void;

  constructor(tools: readonly McpTool[], daemon: CallDaemon, reportError: (message: string, error: unknown) => void) {
    this.tools = new Map(tools.map((tool) => [tool.name, tool]));
    this.daemon = daemon;
    this.reportError = reportError;
  }

  async handleLine(line: string): Promise<JsonRpcResponse | null> {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      return failure(null, JSON_RPC_ERRORS.parse, "Message is not valid JSON");
    }
    if (!isIncomingMessage(message)) return failure(null, JSON_RPC_ERRORS.invalidRequest, "Message has no method");
    if (message.id === undefined) return null;
    return this.handleRequest(message.id, message.method, message.params);
  }

  private async handleRequest(id: JsonRpcId, method: string, params: unknown): Promise<JsonRpcResponse> {
    if (method === "initialize") return success(id, this.initialize(params));
    if (method === "ping") return success(id, {});
    if (method === "tools/list") return success(id, { tools: [...this.tools.values()].map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })) });
    if (method === "tools/call") return this.callTool(id, params);
    return failure(id, JSON_RPC_ERRORS.methodNotFound, `Method ${method} is not supported`);
  }

  private initialize(params: unknown) {
    const requested = readField(params, "protocolVersion");
    const protocolVersion = typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
    return { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS };
  }

  private async callTool(id: JsonRpcId, params: unknown): Promise<JsonRpcResponse> {
    const name = readField(params, "name");
    const tool = typeof name === "string" ? this.tools.get(name) : undefined;
    if (!tool) return failure(id, JSON_RPC_ERRORS.invalidParams, `Unknown tool ${String(name)}`);
    try {
      const result = await tool.call(readField(params, "arguments"), this.daemon);
      return success(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: false });
    } catch (error) {
      if (!isExpectedToolError(error)) {
        this.reportError(`Tool ${tool.name} failed`, error);
        return success(id, { content: [{ type: "text", text: `${tool.name} failed unexpectedly: ${error instanceof Error ? error.message : String(error)}` }], isError: true });
      }
      return success(id, { content: [{ type: "text", text: error.message }], isError: true });
    }
  }
}
