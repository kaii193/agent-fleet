import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Project, Workspace } from "@agent-fleet/shared";
import { workspaceContextPath } from "./workspaces.ts";

const REPOSITORY_INSTRUCTIONS_FILE_NAME = "CLAUDE.md";

export class WorkspaceContextMissingError extends Error {
  override name = "WorkspaceContextMissingError";
}

export interface RunContextFiles {
  isDirectory(path: string): Promise<boolean>;
  readWorkspaceContext(workspace: Workspace): Promise<string | null>;
  writeWorkspaceContext(workspace: Workspace, content: string): Promise<void>;
  assertWorkspaceContextReady(workspace: Workspace): Promise<void>;
  prepareRunContext(runId: string, workspace: Workspace | null, project: Project, instructions: string | null): Promise<string | null>;
}

function isFileNotFound(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function readOptionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isFileNotFound(error)) return null;
    throw error;
  }
}

function hasContent(text: string | null): text is string {
  return text !== null && text.trim().length > 0;
}

export function composeRunContext(
  workspaceContext: { path: string; content: string } | null,
  repositoryInstructions: { path: string; content: string } | null,
  taskInstructions: string | null = null,
): string | null {
  const sections: string[] = [];
  if (taskInstructions) sections.push(`# Your task (from Agent Fleet)\n\n${taskInstructions.trim()}`);
  if (workspaceContext) {
    sections.push(`# Workspace context (from ${workspaceContext.path})\n\n${workspaceContext.content.trim()}`);
  }
  if (repositoryInstructions) {
    sections.push(`# Repository instructions (from ${repositoryInstructions.path})\n\n${repositoryInstructions.content.trim()}`);
  }
  return sections.length > 0 ? `${sections.join("\n\n")}\n` : null;
}

export class RunContextWriter implements RunContextFiles {
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  async isDirectory(path: string): Promise<boolean> {
    try {
      return (await stat(path)).isDirectory();
    } catch (error) {
      if (isFileNotFound(error)) return false;
      throw error;
    }
  }

  readWorkspaceContext(workspace: Workspace): Promise<string | null> {
    return readOptionalFile(workspaceContextPath(workspace));
  }

  async writeWorkspaceContext(workspace: Workspace, content: string): Promise<void> {
    await writeFile(workspaceContextPath(workspace), content, "utf8");
  }

  async assertWorkspaceContextReady(workspace: Workspace): Promise<void> {
    await this.loadRequiredWorkspaceContext(workspace);
  }

  async prepareRunContext(runId: string, workspace: Workspace | null, project: Project, instructions: string | null): Promise<string | null> {
    const workspaceContext = workspace ? await this.loadRequiredWorkspaceContext(workspace) : null;
    const instructionsPath = join(project.repoPath, REPOSITORY_INSTRUCTIONS_FILE_NAME);
    const repositoryInstructions = await readOptionalFile(instructionsPath);
    const composed = composeRunContext(
      workspaceContext,
      hasContent(repositoryInstructions) ? { path: instructionsPath, content: repositoryInstructions } : null,
      instructions,
    );
    if (composed === null) return null;

    await mkdir(this.directory, { recursive: true });
    const contextFilePath = join(this.directory, `${runId}.context.md`);
    await writeFile(contextFilePath, composed, "utf8");
    return contextFilePath;
  }

  private async loadRequiredWorkspaceContext(workspace: Workspace): Promise<{ path: string; content: string }> {
    const path = workspaceContextPath(workspace);
    const content = await readOptionalFile(path);
    if (!hasContent(content)) {
      throw new WorkspaceContextMissingError(`Workspace "${workspace.name}" needs a non-empty ${path} before runs can start`);
    }
    return { path, content };
  }
}
