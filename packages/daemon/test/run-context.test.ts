import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, Workspace } from "@agent-fleet/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { RunContextWriter, WorkspaceContextMissingError } from "../src/run-context.ts";

let workspaceRoot = "";
let repoPath = "";
let writer: RunContextWriter;
let workspace: Workspace;
let project: Project;

beforeEach(async () => {
  workspaceRoot = await mkdtemp(join(tmpdir(), "agent-fleet-ws-"));
  repoPath = await mkdtemp(join(tmpdir(), "agent-fleet-repo-"));
  writer = new RunContextWriter(await mkdtemp(join(tmpdir(), "agent-fleet-contexts-")));
  workspace = { id: "w1", name: "GoFind", rootPath: workspaceRoot, repos: [], sharedSkills: [], contextPath: null, claudeMdExcludes: [] };
  project = { id: "p1", name: "mvp", repoPath };
});

describe("RunContextWriter", () => {
  it("combines the workspace AGENTS.md and the repository CLAUDE.md into one file for the run", async () => {
    await writeFile(join(workspaceRoot, "AGENTS.md"), "core owns the API\n");
    await writeFile(join(repoPath, "CLAUDE.md"), "use pnpm\n");

    const contextFile = await writer.prepareRunContext("run-1", workspace, project, null);
    const text = await readFile(contextFile ?? "", "utf8");

    expect(text).toContain(`# Workspace context (from ${join(workspaceRoot, "AGENTS.md")})`);
    expect(text).toContain("core owns the API");
    expect(text).toContain(`# Repository instructions (from ${join(repoPath, "CLAUDE.md")})`);
    expect(text).toContain("use pnpm");
    expect(text.indexOf("core owns the API")).toBeLessThan(text.indexOf("use pnpm"));
  });

  it("refuses to prepare a run when the workspace AGENTS.md is missing, naming the file", async () => {
    await expect(writer.prepareRunContext("run-1", workspace, project, null)).rejects.toThrow(join(workspaceRoot, "AGENTS.md"));
  });

  it("treats a whitespace-only AGENTS.md as missing", async () => {
    await writeFile(join(workspaceRoot, "AGENTS.md"), "   \n\n");

    await expect(writer.assertWorkspaceContextReady(workspace)).rejects.toThrow(WorkspaceContextMissingError);
  });

  it("includes only the repository instructions for a project outside any workspace", async () => {
    await writeFile(join(repoPath, "CLAUDE.md"), "use pnpm\n");

    const text = await readFile((await writer.prepareRunContext("run-1", null, project, null)) ?? "", "utf8");

    expect(text).not.toContain("Workspace context");
    expect(text).toContain("use pnpm");
  });

  it("returns no file when there is nothing to add", async () => {
    expect(await writer.prepareRunContext("run-1", null, project, null)).toBeNull();
  });

  it("writes and reads back the workspace AGENTS.md", async () => {
    await writer.writeWorkspaceContext(workspace, "shared rules\n");

    expect(await writer.readWorkspaceContext(workspace)).toBe("shared rules\n");
  });

  it("reports whether a workspace folder exists", async () => {
    expect(await writer.isDirectory(workspaceRoot)).toBe(true);
    expect(await writer.isDirectory(join(workspaceRoot, "nope"))).toBe(false);
  });
});
