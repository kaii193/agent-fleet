import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export const GUIDE_SKILLS = ["gf-write-requirement", "gf-fleet-task"] as const;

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

export function readTaskWritingGuide(directory: string): Promise<GuideSection[]> {
  return Promise.all(GUIDE_SKILLS.map((skill) => readSection(directory, skill)));
}
