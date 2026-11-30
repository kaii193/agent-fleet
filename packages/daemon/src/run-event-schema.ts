import type { RunEvent } from "@agent-fleet/shared";
import { z } from "zod";

export const runEventSchema: z.ZodType<RunEvent> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("session-started"), sessionId: z.string(), cwd: z.string(), model: z.string() }),
  z.object({ kind: z.literal("assistant-text"), text: z.string() }),
  z.object({ kind: z.literal("tool-call"), toolUseId: z.string(), toolName: z.string(), inputSummary: z.string() }),
  z.object({ kind: z.literal("tool-result"), toolUseId: z.string(), isError: z.boolean(), summary: z.string() }),
  z.object({ kind: z.literal("permission-denied"), toolName: z.string(), reason: z.string() }),
  z.object({ kind: z.literal("goal-feedback"), text: z.string() }),
  z.object({ kind: z.literal("goal-gave-up"), text: z.string() }),
  z.object({
    kind: z.literal("result"),
    subtype: z.string(),
    isError: z.boolean(),
    sessionId: z.string(),
    numTurns: z.number(),
    totalCostUsd: z.number(),
    resultText: z.string(),
  }),
  z.object({ kind: z.literal("unparseable"), raw: z.string() }),
]);
