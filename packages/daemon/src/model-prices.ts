export interface TokenUsage {
  model: string;
  isFast: boolean;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWrite5mTokens: number;
  cacheWrite1hTokens: number;
  outputTokens: number;
}

interface ModelPrice {
  name: string;
  input: number;
  cacheRead: number;
  output: number;
  longPrompt?: { overTokens: number; factor: number };
}

const TOKENS_PER_PRICE_UNIT = 1_000_000;
const CACHE_WRITE_5M_FACTOR = 1.25;
const CACHE_WRITE_1H_FACTOR = 2;
const FAST_MODE_FACTOR = 2;

const PRICES_NEWEST_FIRST: readonly ModelPrice[] = [
  { name: "fable-5-2", input: 8, cacheRead: 0.2, output: 40 },
  { name: "mythos-5-2", input: 8, cacheRead: 0.2, output: 40 },
  { name: "fable-5-1", input: 10, cacheRead: 0.25, output: 50 },
  { name: "mythos-5-1", input: 10, cacheRead: 0.25, output: 50 },
  { name: "fable-5", input: 10, cacheRead: 1, output: 50 },
  { name: "mythos-5", input: 10, cacheRead: 1, output: 50 },
  { name: "opus-5-6", input: 4, cacheRead: 0.2, output: 20 },
  { name: "opus-5-5", input: 4, cacheRead: 0.2, output: 20 },
  { name: "opus-5", input: 5, cacheRead: 0.5, output: 25 },
  { name: "opus-4-8", input: 5, cacheRead: 0.5, output: 25 },
  { name: "opus-4-7", input: 5, cacheRead: 0.5, output: 25 },
  { name: "opus-4-6", input: 5, cacheRead: 0.5, output: 25 },
  { name: "opus-4-5", input: 5, cacheRead: 0.5, output: 25 },
  { name: "sonnet-5-6", input: 2, cacheRead: 0.1, output: 10 },
  { name: "sonnet-5-5", input: 2, cacheRead: 0.1, output: 10 },
  { name: "sonnet-5", input: 2, cacheRead: 0.2, output: 10 },
  { name: "sonnet-4-6", input: 3, cacheRead: 0.3, output: 15 },
  { name: "sonnet-4-5", input: 3, cacheRead: 0.3, output: 15 },
  { name: "haiku-5-5", input: 0.1, cacheRead: 0.01, output: 0.5, longPrompt: { overTokens: 100_000, factor: 5 } },
  { name: "haiku-4-5", input: 1, cacheRead: 0.1, output: 5 },
];

const familyOf = (name: string): string => name.split("-")[0] ?? name;

function isVersionOf(model: string, name: string): boolean {
  const start = model.indexOf(name);
  return start >= 0 && !/^-\d{1,2}(?!\d)/.test(model.slice(start + name.length));
}

function priceOf(model: string): ModelPrice | null {
  const listed = PRICES_NEWEST_FIRST.find(({ name }) => isVersionOf(model, name));
  return listed ?? PRICES_NEWEST_FIRST.find(({ name }) => model.includes(familyOf(name))) ?? null;
}

export function costOf(usage: TokenUsage): number {
  const price = priceOf(usage.model);
  if (!price) return 0;
  const promptTokens = usage.inputTokens + usage.cacheReadTokens + usage.cacheWrite5mTokens + usage.cacheWrite1hTokens;
  const isLongPrompt = price.longPrompt !== undefined && promptTokens > price.longPrompt.overTokens;
  const factor = (isLongPrompt ? (price.longPrompt?.factor ?? 1) : 1) * (usage.isFast ? FAST_MODE_FACTOR : 1);
  const inputUnits = usage.inputTokens + usage.cacheWrite5mTokens * CACHE_WRITE_5M_FACTOR + usage.cacheWrite1hTokens * CACHE_WRITE_1H_FACTOR;
  return (factor * (inputUnits * price.input + usage.cacheReadTokens * price.cacheRead + usage.outputTokens * price.output)) / TOKENS_PER_PRICE_UNIT;
}
