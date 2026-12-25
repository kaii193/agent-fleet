import type { SkillsReport } from "./protocol.ts";

export interface SkillUpdate {
  names: string[];
  isOriginUnknown: boolean;
  isReinstalledOnStart: boolean;
}

const GROUPS_IN_ORDER = [
  { isOriginUnknown: false, isReinstalledOnStart: true },
  { isOriginUnknown: false, isReinstalledOnStart: false },
  { isOriginUnknown: true, isReinstalledOnStart: true },
  { isOriginUnknown: true, isReinstalledOnStart: false },
];

export function skillUpdatesOf(report: SkillsReport): SkillUpdate[] {
  const kept = report.skills
    .filter((skill) => skill.state === "edited" && skill.hasNewVersion)
    .map(({ name, isOriginUnknown = false }) => ({ name, isOriginUnknown, isReinstalledOnStart: report.installsWhenMissing?.includes(name) ?? false }));
  return GROUPS_IN_ORDER.map((group) => ({
    names: kept.filter((skill) => skill.isOriginUnknown === group.isOriginUnknown && skill.isReinstalledOnStart === group.isReinstalledOnStart).map((skill) => skill.name),
    ...group,
  })).filter((update) => update.names.length > 0);
}
