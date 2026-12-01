export interface ModelOption {
  alias: string;
  label: string;
  hint: string;
}

export const MODEL_OPTIONS: readonly ModelOption[] = [
  { alias: "fable", label: "Fable 5.2", hint: "most capable, highest cost" },
  { alias: "opus", label: "Opus 5.5", hint: "deep reasoning: planning, review" },
  { alias: "sonnet", label: "Sonnet 5.5", hint: "balanced: everyday development" },
  { alias: "haiku", label: "Haiku 5.5", hint: "fastest, cheapest: small, clear tasks" },
];

export function describeModel(model: string | null): string {
  if (!model) return "default model";
  return MODEL_OPTIONS.find((option) => option.alias === model)?.label ?? model;
}
