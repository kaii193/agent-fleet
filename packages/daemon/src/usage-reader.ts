import { z } from "zod";
import type { TokenUsage } from "./model-prices.ts";

export interface MessageUsage extends TokenUsage {
  messageId: string;
  isComplete: boolean;
}

const USAGE_FIELD = '"usage"';
const CHARACTERS_PER_TOKEN = 4;
const SYNTHETIC_MODEL = "<synthetic>";

const usageSchema = z.object({
  input_tokens: z.number().default(0),
  cache_read_input_tokens: z.number().nullish(),
  cache_creation_input_tokens: z.number().nullish(),
  cache_creation: z.object({ ephemeral_5m_input_tokens: z.number().default(0), ephemeral_1h_input_tokens: z.number().default(0) }).nullish(),
  output_tokens: z.number().default(0),
  speed: z.string().nullish(),
});

const messageSchema = z.object({ id: z.string(), model: z.string(), usage: usageSchema });

const blockSchema = z.object({ text: z.string().optional(), thinking: z.string().optional(), input: z.unknown().optional() });

const lineSchema = z.union([
  z.object({ type: z.literal("stream_event"), parent_tool_use_id: z.string().nullish(), event: z.object({ type: z.literal("message_start"), message: messageSchema }) }),
  z.object({ type: z.literal("stream_event"), parent_tool_use_id: z.string().nullish(), event: z.object({ type: z.literal("message_delta"), usage: z.object({ output_tokens: z.number() }) }) }),
  z.object({ type: z.literal("assistant"), message: messageSchema.extend({ content: z.array(blockSchema) }) }),
]);

function parseLine(line: string): z.infer<typeof lineSchema> | null {
  if (!line.includes(USAGE_FIELD)) return null;
  try {
    return lineSchema.safeParse(JSON.parse(line)).data ?? null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function usageOf({ id, model, usage }: z.infer<typeof messageSchema>): MessageUsage {
  const cacheWrite1hTokens = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0;
  return {
    messageId: id,
    model,
    isFast: usage.speed === "fast",
    inputTokens: usage.input_tokens,
    cacheReadTokens: usage.cache_read_input_tokens ?? 0,
    cacheWrite5mTokens: Math.max(0, (usage.cache_creation_input_tokens ?? 0) - cacheWrite1hTokens),
    cacheWrite1hTokens,
    outputTokens: usage.output_tokens,
    isComplete: false,
  };
}

function charactersIn(content: readonly z.infer<typeof blockSchema>[]): number {
  return content.reduce((sum, { text, thinking, input }) => sum + (text?.length ?? 0) + (thinking?.length ?? 0) + (input === undefined ? 0 : JSON.stringify(input).length), 0);
}

export class UsageReader {
  readonly #streaming = new Map<string, MessageUsage>();
  readonly #streamedIds = new Set<string>();
  readonly #writtenCharacters = new Map<string, number>();

  read(line: string): MessageUsage | null {
    const parsed = parseLine(line);
    if (!parsed) return null;
    if (parsed.type === "assistant") return this.#readWholeMessage(parsed.message);
    const conversation = parsed.parent_tool_use_id ?? "";
    if (parsed.event.type === "message_start") {
      const started = usageOf(parsed.event.message);
      this.#streaming.set(conversation, started);
      this.#streamedIds.add(started.messageId);
      return started;
    }
    const started = this.#streaming.get(conversation);
    return started ? { ...started, outputTokens: parsed.event.usage.output_tokens, isComplete: true } : null;
  }

  #readWholeMessage(message: z.infer<typeof messageSchema> & { content: readonly z.infer<typeof blockSchema>[] }): MessageUsage | null {
    if (message.model === SYNTHETIC_MODEL || this.#streamedIds.has(message.id)) return null;
    const written = (this.#writtenCharacters.get(message.id) ?? 0) + charactersIn(message.content);
    this.#writtenCharacters.set(message.id, written);
    const usage = usageOf(message);
    return { ...usage, outputTokens: Math.max(usage.outputTokens, Math.ceil(written / CHARACTERS_PER_TOKEN)) };
  }
}
