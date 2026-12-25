import { describe, expect, it } from "vitest";
import { costOf, type TokenUsage } from "../src/model-prices.ts";
import { remainingBudgetUsd, RunCost } from "../src/run-cost.ts";
import { UsageReader, type MessageUsage } from "../src/usage-reader.ts";

const MILLION = 1_000_000;

const tokens = (model: string, counts: Partial<TokenUsage> = {}): TokenUsage => ({ model, isFast: false, inputTokens: 0, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0, outputTokens: 0, ...counts });
const message = (messageId: string, outputTokens: number): MessageUsage => ({ ...tokens("claude-opus-5-6", { outputTokens }), messageId, isComplete: true });
const ONE_DOLLAR_OF_OUTPUT = 50_000;

describe("costOf", () => {
  it("gives the cost real Claude reported for the same tokens", () => {
    const oneHourOnly = tokens("claude-haiku-5-5", { inputTokens: 4, outputTokens: 290, cacheReadTokens: 90_621, cacheWrite1hTokens: 540 });
    const withSubagent = [
      tokens("claude-haiku-5-5", { inputTokens: 12, outputTokens: 2_811, cacheWrite5mTokens: 37_908, cacheWrite1hTokens: 28_222 }),
      ...[91_561, 91_561].map((cacheReadTokens) => tokens("claude-haiku-5-5", { cacheReadTokens })),
    ];

    expect(costOf(oneHourOnly)).toBeCloseTo(0.00115961, 9);
    expect(withSubagent.reduce((sum, usage) => sum + costOf(usage), 0)).toBeCloseTo(0.01362082, 9);
  });

  it.each([
    ["claude-opus-5-6", 0.2],
    ["claude-opus-5-20260101", 0.5],
    ["us.anthropic.claude-sonnet-5-6", 0.1],
    ["claude-opus-5-6[1m]", 0.2],
    ["claude-opus-9-1", 0.2],
  ])("prices cache reads of %s at %s USD per million", (model, expected) => {
    expect(costOf(tokens(model, { cacheReadTokens: MILLION }))).toBeCloseTo(expected);
  });

  it("charges the higher Haiku price only for a prompt over 100,000 tokens", () => {
    expect(costOf(tokens("claude-haiku-5-5", { inputTokens: 100_000 }))).toBeCloseTo(0.01);
    expect(costOf(tokens("claude-haiku-5-5", { inputTokens: 200_000 }))).toBeCloseTo(0.1);
  });

  it("doubles the price in fast mode", () => {
    expect(costOf({ ...tokens("claude-opus-5-5", { outputTokens: MILLION }), isFast: true })).toBeCloseTo(40);
  });

  it("counts nothing for a model it does not know", () => {
    expect(costOf(tokens("fake", { outputTokens: MILLION }))).toBe(0);
  });
});

describe("RunCost", () => {
  it("adds a resumed process that reports only its own cost to the earlier part", () => {
    const cost = new RunCost(2);
    cost.addUsage(message("a", ONE_DOLLAR_OF_OUTPUT));
    cost.settle(1.1);

    expect(cost.totalUsd()).toBeCloseTo(3.1);
  });

  it("does not count the earlier part twice when the reported total includes it", () => {
    const cost = new RunCost(2);
    cost.addUsage(message("a", ONE_DOLLAR_OF_OUTPUT));
    cost.settle(3);

    expect(cost.totalUsd()).toBeCloseTo(3);
  });

  it("replaces its own count with the reported total and counts on from there", () => {
    const cost = new RunCost(0);
    cost.addUsage(message("a", ONE_DOLLAR_OF_OUTPUT));
    cost.settle(1.2);
    cost.addUsage(message("b", ONE_DOLLAR_OF_OUTPUT));

    expect(cost.totalUsd()).toBeCloseTo(2.2);
  });

  it("counts a message once when its usage arrives twice", () => {
    const cost = new RunCost(0);
    cost.addUsage(message("a", 1));
    cost.addUsage(message("a", ONE_DOLLAR_OF_OUTPUT));

    expect(cost.totalUsd()).toBeCloseTo(1);
  });

  it("keeps the earlier part when a refused resume reports a cost of zero", () => {
    const cost = new RunCost(2);
    cost.settle(0);

    expect(cost.totalUsd()).toBe(2);
  });
});

describe("remainingBudgetUsd", () => {
  it("takes what was spent off the limit and never goes to zero", () => {
    expect(remainingBudgetUsd(null, 3)).toBeNull();
    expect(remainingBudgetUsd(5, 3)).toBe(2);
    expect(remainingBudgetUsd(5, 6)).toBe(0.01);
  });
});

describe("UsageReader", () => {
  const usage = { input_tokens: 2, cache_read_input_tokens: 18_041, cache_creation_input_tokens: 25_894, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 25_894 }, output_tokens: 6, speed: "standard" };
  const startLine = JSON.stringify({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_start", message: { id: "m1", model: "claude-haiku-5-5", usage } } });
  const deltaLine = JSON.stringify({ type: "stream_event", parent_tool_use_id: null, event: { type: "message_delta", usage: { output_tokens: 1_169 } } });
  const assistantLine = (id: string, content: unknown[], model = "claude-haiku-5-5") => JSON.stringify({ type: "assistant", parent_tool_use_id: "t1", message: { id, model, usage, content } });

  it("reads the input when a message starts and the exact output when it ends", () => {
    const reader = new UsageReader();

    expect(reader.read(startLine)).toMatchObject({ messageId: "m1", cacheReadTokens: 18_041, cacheWrite5mTokens: 0, cacheWrite1hTokens: 25_894, isComplete: false });
    expect(reader.read(assistantLine("m1", [{ type: "text", text: "hello" }]))).toBeNull();
    expect(reader.read(deltaLine)).toMatchObject({ messageId: "m1", cacheWrite1hTokens: 25_894, outputTokens: 1_169, isComplete: true });
  });

  it("estimates the output of a subagent message, which is not streamed, from all it wrote", () => {
    const reader = new UsageReader();
    reader.read(assistantLine("m2", [{ type: "text", text: "a".repeat(400) }]));

    expect(reader.read(assistantLine("m2", [{ type: "tool_use", input: "b".repeat(398) }]))).toMatchObject({ messageId: "m2", cacheReadTokens: 18_041, outputTokens: 200 });
  });

  it.each([["not json", '{"usage"'], ["a line without usage", '{"type":"user"}'], ["a message Claude Code wrote itself", assistantLine("m3", [], "<synthetic>")], ["an end without a start", deltaLine]])("ignores %s", (_, line) => {
    expect(new UsageReader().read(line)).toBeNull();
  });
});
