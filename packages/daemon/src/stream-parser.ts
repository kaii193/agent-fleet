import type { RunEvent } from "@agent-fleet/shared";
import { z } from "zod";

const SUMMARY_MAX_LENGTH = 200;
const GOAL_FEEDBACK_MAX_LENGTH = 1000;
const GOAL_FEEDBACK_PREFIX = "Stop hook feedback:";
const GOAL_CAP_NOTIFICATION_KEY = "stop-hook-block-cap";
const RAW_LINE_MAX_LENGTH = 500;

const envelopeSchema = z.object({ type: z.string() });

const systemInitSchema = z.object({
  subtype: z.literal("init"),
  session_id: z.string(),
  cwd: z.string(),
  model: z.string(),
});

const permissionDeniedSchema = z.object({
  subtype: z.literal("permission_denied"),
  tool_name: z.string(),
  decision_reason: z.string().optional(),
  message: z.string().optional(),
  decision_reason_type: z.string().optional(),
});

const systemSubtypeSchema = z.object({ subtype: z.string() });

const notificationSchema = z.object({ subtype: z.literal("notification"), key: z.string(), text: z.string().optional() });

const assistantSchema = z.object({
  message: z.object({
    content: z.array(
      z.union([
        z.object({ type: z.literal("text"), text: z.string() }),
        z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.unknown() }),
        z.object({ type: z.string() }),
      ]),
    ),
  }),
});

const toolResultContentSchema = z.union([
  z.string(),
  z.array(z.union([z.object({ type: z.literal("text"), text: z.string() }), z.object({ type: z.string() })])),
]);

const userSchema = z.object({
  message: z.object({
    content: z.union([
      z.string(),
      z.array(
        z.union([
          z.object({
            type: z.literal("tool_result"),
            tool_use_id: z.string(),
            is_error: z.boolean().optional(),
            content: toolResultContentSchema.optional(),
          }),
          z.object({ type: z.literal("text"), text: z.string() }),
          z.object({ type: z.string() }),
        ]),
      ),
    ]),
  }),
});

const resultSchema = z.object({
  subtype: z.string(),
  is_error: z.boolean(),
  session_id: z.string(),
  num_turns: z.number(),
  total_cost_usd: z.number(),
  result: z.string().optional(),
});

type LineHandler = (line: unknown, raw: string) => RunEvent[];

function truncate(text: string, maxLength: number): string {
  return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`;
}

function unparseable(raw: string): RunEvent[] {
  return [{ kind: "unparseable", raw: truncate(raw, RAW_LINE_MAX_LENGTH) }];
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

// A tool's output keeps its start (what ran) and its end, where test runners print their summary
// ("3 failed, 12 passed"); the watchdog reads both.
const SUMMARY_TAIL_LENGTH = 200;

function headAndTail(text: string): string {
  if (text.length <= SUMMARY_MAX_LENGTH + SUMMARY_TAIL_LENGTH) return text;
  return `${text.slice(0, SUMMARY_MAX_LENGTH)}… ${text.slice(-SUMMARY_TAIL_LENGTH)}`;
}

function summarizeToolResultContent(content: z.infer<typeof toolResultContentSchema> | undefined): string {
  if (content === undefined) return "";
  if (typeof content === "string") return headAndTail(content);
  const text = content.map((block) => ("text" in block ? block.text : `[${block.type}]`)).join(" ");
  return headAndTail(text);
}

function handleSystemLine(line: unknown, raw: string): RunEvent[] {
  const subtype = systemSubtypeSchema.safeParse(line);
  if (!subtype.success) return unparseable(raw);

  if (subtype.data.subtype === "init") {
    const init = systemInitSchema.safeParse(line);
    if (!init.success) return unparseable(raw);
    return [{ kind: "session-started", sessionId: init.data.session_id, cwd: init.data.cwd, model: init.data.model }];
  }

  if (subtype.data.subtype === "permission_denied") {
    const denial = permissionDeniedSchema.safeParse(line);
    if (!denial.success) return unparseable(raw);
    const reason = denial.data.decision_reason ?? denial.data.message ?? denial.data.decision_reason_type ?? "unknown";
    return [{ kind: "permission-denied", toolName: denial.data.tool_name, reason }];
  }

  const notification = notificationSchema.safeParse(line);
  if (notification.success && notification.data.key === GOAL_CAP_NOTIFICATION_KEY) {
    return [{ kind: "goal-gave-up", text: notification.data.text ?? "The goal was still not met when the round limit was reached" }];
  }

  return [];
}

function handleAssistantLine(line: unknown, raw: string): RunEvent[] {
  const assistant = assistantSchema.safeParse(line);
  if (!assistant.success) return unparseable(raw);

  return assistant.data.message.content.flatMap((block): RunEvent[] => {
    if ("text" in block) return [{ kind: "assistant-text", text: block.text }];
    if ("name" in block) {
      return [
        {
          kind: "tool-call",
          toolUseId: block.id,
          toolName: block.name,
          inputSummary: truncate(JSON.stringify(block.input) ?? "", SUMMARY_MAX_LENGTH),
        },
      ];
    }
    return [];
  });
}

function handleUserLine(line: unknown, raw: string): RunEvent[] {
  const user = userSchema.safeParse(line);
  if (!user.success) return unparseable(raw);
  if (typeof user.data.message.content === "string") return [];

  return user.data.message.content.flatMap((block): RunEvent[] => {
    if ("text" in block && block.text.startsWith(GOAL_FEEDBACK_PREFIX)) {
      return [{ kind: "goal-feedback", text: truncate(block.text.slice(GOAL_FEEDBACK_PREFIX.length).trim(), GOAL_FEEDBACK_MAX_LENGTH) }];
    }
    if (!("tool_use_id" in block)) return [];
    return [
      {
        kind: "tool-result",
        toolUseId: block.tool_use_id,
        isError: block.is_error ?? false,
        summary: summarizeToolResultContent(block.content),
      },
    ];
  });
}

function handleResultLine(line: unknown, raw: string): RunEvent[] {
  const result = resultSchema.safeParse(line);
  if (!result.success) return unparseable(raw);

  return [
    {
      kind: "result",
      subtype: result.data.subtype,
      isError: result.data.is_error,
      sessionId: result.data.session_id,
      numTurns: result.data.num_turns,
      totalCostUsd: result.data.total_cost_usd,
      resultText: result.data.result ?? "",
    },
  ];
}

const HANDLERS_BY_TYPE: Readonly<Record<string, LineHandler>> = {
  system: handleSystemLine,
  assistant: handleAssistantLine,
  user: handleUserLine,
  result: handleResultLine,
};

export function parseStreamLine(line: string): RunEvent[] {
  const raw = line.trim();
  if (!raw) return [];

  const parsed = parseJson(raw);
  if (parsed === undefined) return unparseable(raw);

  const envelope = envelopeSchema.safeParse(parsed);
  if (!envelope.success) return unparseable(raw);

  const handler = HANDLERS_BY_TYPE[envelope.data.type];
  if (!handler) return [];
  return handler(parsed, raw);
}
