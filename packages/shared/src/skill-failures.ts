import type { SkillStatus } from "./protocol.ts";

// scripts/install.mjs imports this file from a fresh clone, before anything is installed: it may
// import only types.

export interface SkillFailure {
  names: string[];
  reason: string;
}

const ANY_SKILL_NAME = "<skill>";

// One cause, such as a folder that cannot be written, usually stops every skill. Reasons that differ
// only in the skill's own name are the same cause, and are told once with the skills it stopped.
export function skillFailuresOf(skills: readonly SkillStatus[]): SkillFailure[] {
  const failures = new Map<string, SkillFailure>();
  for (const { name, detail } of skills.filter((skill) => skill.state === "failed")) {
    const reason = detail ?? "unknown reason";
    const cause = reason.replaceAll(name, ANY_SKILL_NAME);
    const known = failures.get(cause);
    failures.set(cause, known ? { names: [...known.names, name], reason: cause } : { names: [name], reason });
  }
  return [...failures.values()];
}
