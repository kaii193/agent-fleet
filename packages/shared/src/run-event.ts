export type RunEvent =
  | { kind: "session-started"; sessionId: string; cwd: string; model: string }
  | { kind: "assistant-text"; text: string }
  | { kind: "tool-call"; toolUseId: string; toolName: string; inputSummary: string }
  | { kind: "tool-result"; toolUseId: string; isError: boolean; summary: string }
  | { kind: "permission-denied"; toolName: string; reason: string }
  | { kind: "goal-feedback"; text: string }
  | { kind: "goal-gave-up"; text: string }
  | {
      kind: "result";
      subtype: string;
      isError: boolean;
      sessionId: string;
      numTurns: number;
      totalCostUsd: number;
      resultText: string;
    }
  | { kind: "unparseable"; raw: string };
