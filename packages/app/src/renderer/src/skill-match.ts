import type { SkillSummary } from "@agent-fleet/shared";

const DIACRITICS = /\p{M}/gu;
const SEPARATORS = /[\s\-_]+/g;

function fold(text: string): string {
  return text.normalize("NFD").replace(DIACRITICS, "").replaceAll("đ", "d").replaceAll("Đ", "D").toLowerCase();
}

function isSubsequence(needle: string, haystack: string): boolean {
  let position = 0;
  for (const character of needle) {
    position = haystack.indexOf(character, position);
    if (position < 0) return false;
    position += 1;
  }
  return true;
}

export function matchScore(skill: SkillSummary, query: string): number {
  const needle = fold(query.trim());
  if (!needle) return 1;
  const name = fold(skill.name);
  if (name.includes(needle)) return 3;
  if (fold(skill.description).includes(needle)) return 2;
  return isSubsequence(needle.replace(SEPARATORS, ""), name.replace(SEPARATORS, "")) ? 1 : 0;
}
