import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const GUIDE_SKILLS = ["af-write-requirement", "af-fleet-task"] as const;

export type GuideSection = { skill: string; path: string; content: string } | { skill: string; path: string; content: null };

const FRONTMATTER_PATTERN = /^﻿?---\r?\n[\s\S]*?\r?\n---\r?\n/;

export function skillsDirectory(environment: NodeJS.ProcessEnv): string {
  return environment.AGENT_FLEET_SKILLS_DIR ?? join(homedir(), ".claude", "skills");
}

async function readSection(directory: string, skill: string): Promise<GuideSection> {
  const path = join(directory, skill, "SKILL.md");
  try {
    const text = await readFile(path, "utf8");
    return { skill, path, content: text.replace(FRONTMATTER_PATTERN, "").trim() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { skill, path, content: null };
    throw error;
  }
}

export const PROJECT_GUIDE_SKILL = "af-fleet-task";
// Repositories set up before the af- prefix keep their own rules under the old name.
const LEGACY_PROJECT_GUIDE_SKILL = "gf-fleet-task";

export async function readTaskWritingGuide(directory: string, repoPath: string | null = null): Promise<GuideSection[]> {
  const sections = await Promise.all(GUIDE_SKILLS.map((skill) => readSection(directory, skill)));
  if (!repoPath) return sections;
  const current = await readSection(join(repoPath, ".claude", "skills"), PROJECT_GUIDE_SKILL);
  const project = current.content === null ? { ...(await readSection(join(repoPath, ".claude", "skills"), LEGACY_PROJECT_GUIDE_SKILL)), skill: PROJECT_GUIDE_SKILL } : current;
  if (project.content === null) return sections;
  return sections.map((section) => (section.skill === PROJECT_GUIDE_SKILL ? project : section));
}
