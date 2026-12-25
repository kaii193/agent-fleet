import { describe, expect, it } from "vitest";
import { buildClaudeArgs, InvalidRunOptionsError, type ClaudeRunOptions } from "../src/claude-command.ts";

const VALID_OPTIONS: ClaudeRunOptions = {
  worktreeName: "run-abc123",
  allowedTools: ["Read", "Edit"],
  maxTurns: 10,
  maxBudgetUsd: 1.5,
};

function valueAfter(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

describe("buildClaudeArgs", () => {
  it("runs headless with stream-json output, started inside the prepared worktree rather than through --worktree", () => {
    const args = buildClaudeArgs(VALID_OPTIONS);

    expect(args[0]).toBe("-p");
    expect(args).not.toContain("--worktree");
    expect(valueAfter(args, "--output-format")).toBe("stream-json");
    expect(args).toContain("--verbose");
    expect(args).toContain("--include-partial-messages");
  });

  it("uses auto permission mode, so an agent works like Claude Code in a terminal with its safety check", () => {
    expect(valueAfter(buildClaudeArgs(VALID_OPTIONS), "--permission-mode")).toBe("auto");
  });

  it("never passes a permission bypass flag or mode", () => {
    const joined = buildClaudeArgs(VALID_OPTIONS).join(" ");

    expect(joined).not.toMatch(/bypassPermissions/i);
    expect(joined).not.toMatch(/dangerously-skip-permissions/i);
    expect(joined).not.toMatch(/allow-dangerously/i);
  });

  it("denies reading or editing .env and editing deploy/ or .github/, and nothing else by directory", () => {
    const settings = JSON.parse(valueAfter(buildClaudeArgs(VALID_OPTIONS), "--settings") ?? "{}") as { permissions: Record<string, unknown> };

    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Read(**/.env)", "Edit(**/.env)", "Edit(**/deploy/**)", "Edit(**/.github/**)"]));
    expect(settings.permissions).not.toHaveProperty("blockWritesOutsideWorkingDirectories");
    expect(settings.permissions).not.toHaveProperty("blockReadsOutsideWorkingDirectories");
  });

  it("pre-approves the remove-file tool, because auto mode refuses rm", () => {
    expect(valueAfter(buildClaudeArgs(VALID_OPTIONS), "--allowedTools")).toMatch(/Bash\(node ".*\/remove-file\.mjs":\*\)$/);
  });

  it("disables inherited MCP servers", () => {
    expect(buildClaudeArgs(VALID_OPTIONS)).toContain("--strict-mcp-config");
  });

  it("passes the allowed tools, turn limit and budget", () => {
    const args = buildClaudeArgs(VALID_OPTIONS);

    expect(valueAfter(args, "--allowedTools")?.split(",").slice(0, 2)).toEqual(["Read", "Edit"]);
    expect(valueAfter(args, "--max-turns")).toBe("10");
    expect(valueAfter(args, "--max-budget-usd")).toBe("1.5");
  });

  it("leaves the shell available to every agent and denies only the tools it is given", () => {
    expect(buildClaudeArgs(VALID_OPTIONS)).not.toContain("--disallowedTools");
    expect(valueAfter(buildClaudeArgs({ ...VALID_OPTIONS, deniedTools: ["Bash(git push:*)"] }), "--disallowedTools")).toBe("Bash(git push:*)");
  });

  it("appends the run context file to the system prompt only when one is given", () => {
    expect(buildClaudeArgs(VALID_OPTIONS)).not.toContain("--append-system-prompt-file");
    const args = buildClaudeArgs({ ...VALID_OPTIONS, appendSystemPromptFile: "C:/data/run-contexts/r1.context.md" });

    expect(valueAfter(args, "--append-system-prompt-file")).toBe("C:/data/run-contexts/r1.context.md");
  });

  it("adds the model only when one is given", () => {
    expect(buildClaudeArgs(VALID_OPTIONS)).not.toContain("--model");
    expect(valueAfter(buildClaudeArgs({ ...VALID_OPTIONS, model: "sonnet" }), "--model")).toBe("sonnet");
  });

  it.each([
    ["an uppercase worktree name", { worktreeName: "Run" }],
    ["a worktree name with a path separator", { worktreeName: "a/b" }],
    ["a worktree name starting with a dash", { worktreeName: "-x" }],
    ["an empty tool list", { allowedTools: [] }],
    ["zero max turns", { maxTurns: 0 }],
    ["fractional max turns", { maxTurns: 1.5 }],
    ["a zero budget", { maxBudgetUsd: 0 }],
    ["a non-finite budget", { maxBudgetUsd: Number.POSITIVE_INFINITY }],
  ])("rejects %s", (_label, override) => {
    expect(() => buildClaudeArgs({ ...VALID_OPTIONS, ...override })).toThrow(InvalidRunOptionsError);
  });
});
