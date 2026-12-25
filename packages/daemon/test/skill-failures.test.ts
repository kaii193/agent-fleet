import { skillFailuresOf, type SkillStatus } from "@agent-fleet/shared";
import { describe, expect, it } from "vitest";

function failed(name: string, detail: string | null): SkillStatus {
  return { name, state: "failed", hasNewVersion: false, detail };
}

describe("skillFailuresOf", () => {
  it("tells a reason shared by several skills once, with every skill it stopped", () => {
    const reason = "EPERM: operation not permitted, mkdir 'C:\\skills\\.agent-fleet-staging'";
    expect(skillFailuresOf([failed("af-planning", reason), failed("af-setup", reason)])).toEqual([{ names: ["af-planning", "af-setup"], reason }]);
  });

  it("treats reasons that differ only in the skill's own name as one", () => {
    const failures = skillFailuresOf([failed("af-planning", "EPERM: scandir 'C:\\skills\\af-planning'"), failed("af-setup", "EPERM: scandir 'C:\\skills\\af-setup'")]);
    expect(failures).toEqual([{ names: ["af-planning", "af-setup"], reason: "EPERM: scandir 'C:\\skills\\<skill>'" }]);
  });

  it("keeps different reasons apart, and the full path of a skill that failed alone", () => {
    const failures = skillFailuresOf([failed("af-planning", "EPERM: scandir 'C:\\skills\\af-planning'"), failed("af-setup", "ENOSPC: no space left")]);
    expect(failures).toEqual([
      { names: ["af-planning"], reason: "EPERM: scandir 'C:\\skills\\af-planning'" },
      { names: ["af-setup"], reason: "ENOSPC: no space left" },
    ]);
  });

  it("leaves out skills that did not fail", () => {
    expect(skillFailuresOf([{ name: "af-setup", state: "current", hasNewVersion: false, detail: null }])).toEqual([]);
  });
});
