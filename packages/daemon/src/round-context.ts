import type { LedgerRound } from "@agent-fleet/shared";

// Each round is a fresh Claude session in the same worktree, so it does not remember what earlier
// rounds tried. The daemon hands it the facts it recorded and the developers' own hand-over notes
// (docs/design/phase-3-finish-or-stop.md, 5.8). The verifier never reads either file.

export const ROUNDS_FILE = "rounds.md";
export const HANDOFF_FILE = "handoff.md";
const FULL_ROUNDS_KEPT = 3;
const ROUND_HEADING_PATTERN = /^##\s+Round\s+(\d+)\b.*$/gim;
const RULED_OUT_PATTERN = /^###\s*(?:Ruled out|Đã loại)\s*$([\s\S]*?)(?=^###?\s|(?![\s\S]))/im;

export interface HandoffSection {
  round: number;
  text: string;
}

export function handoffSectionsOf(handoff: string): HandoffSection[] {
  const headings = [...handoff.matchAll(ROUND_HEADING_PATTERN)];
  return headings.map((heading, index) => {
    const start = heading.index ?? 0;
    const end = headings[index + 1]?.index ?? handoff.length;
    return { round: Number(heading[1]), text: handoff.slice(start, end).trim() };
  });
}

export function hasHandoffFor(handoff: string, round: number): boolean {
  return handoffSectionsOf(handoff).some((section) => section.round === round);
}

export function handoffInstruction(handoffPath: string, round: number): string {
  return [
    `Before you finish, append to ${handoffPath} (create it if missing; never rewrite earlier sections) a section for this round, exactly in this shape:`,
    `## Round ${round}`,
    "### Tried",
    "### Result",
    "### Ruled out",
    "### Next",
    "### Questions",
    "Under Ruled out, list each approach that did not work and the output or file line that shows it, so no later round tries it again.",
  ].join("\n");
}

function describeRound(round: LedgerRound): string[] {
  const files = Object.entries(round.files).map(([repository, list]) => `${repository}: ${list.join(", ") || "none"}`);
  return [
    `### Round ${round.round}${round.judgement ? ` — ${round.judgement}` : ""}`,
    `- Met: ${round.met.length > 0 ? round.met.join("; ") : "none"}`,
    `- Not met: ${round.notMet.length > 0 ? round.notMet.join("; ") : "none"}`,
    `- Failing checks: ${round.failures.length > 0 ? round.failures.join(" ; ") : "none"}`,
    `- Files changed so far: ${files.join(" · ") || "none"}`,
    ...(round.tried && round.tried.length > 0 ? ["- Tried and did not work (from the run's own log):", ...round.tried.map((attempt) => `  - ${attempt}`)] : []),
    ...(round.stuckRun ? [`- The watchdog ended the developer's run because it was stuck: ${round.stuckRun}. Do not repeat what it was doing.`] : []),
    ...(round.hasHandoff ? [] : ["- The developers left no hand-over note for this round."]),
  ];
}

export function renderRoundContext(ledger: readonly LedgerRound[], handoff: string, note: string | null): string {
  const sections = handoffSectionsOf(handoff);
  const older = sections.slice(0, -FULL_ROUNDS_KEPT);
  const recent = sections.slice(-FULL_ROUNDS_KEPT);
  const ruledOut = older.flatMap((section) => {
    const block = RULED_OUT_PATTERN.exec(section.text)?.[1]?.trim();
    return block ? [`- Round ${section.round}: ${block.replace(/\n+/g, " ")}`] : [];
  });
  const met = [...new Set(ledger.flatMap((round) => round.met))];
  const last = ledger.at(-1);
  return [
    "# What earlier rounds of this task did",
    "",
    "Written by Agent Fleet from what it checked itself. Where the hand-over notes below disagree with these facts, the facts win.",
    "",
    ...(note ? ["## For this round", "", note, ""] : []),
    "## Do not break",
    "",
    ...(last && last.met.length > 0 ? last.met.map((criterion) => `- ${criterion}`) : met.length > 0 ? met.map((criterion) => `- ${criterion} (met in an earlier round)`) : ["- No criterion is met yet."]),
    "",
    "## Rounds, as Agent Fleet checked them",
    "",
    ...(ledger.length > 0 ? ledger.flatMap(describeRound) : ["No round has been checked yet."]),
    "",
    ...(ruledOut.length > 0 ? ["## Ruled out in older rounds", "", ...ruledOut, ""] : []),
    ...(recent.length > 0 ? ["## Hand-over notes from the last rounds", "", ...recent.map((section) => section.text), ""] : []),
  ].join("\n");
}
