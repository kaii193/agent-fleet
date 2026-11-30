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
  it("runs headless in the named worktree with stream-json output", () => {
    const args = buildClaudeArgs(VALID_OPTIONS);

    expect(args[0]).toBe("-p");
    expect(valueAfter(args, "--worktree")).toBe("run-abc123");
    expect(valueAfter(args, "--output-format")).toBe("stream-json");
    expect(args).toContain("--verbose");
  });

  it("uses dontAsk permission mode so unapproved tools are denied instead of prompting", () => {
    expect(valueAfter(buildClaudeArgs(VALID_OPTIONS), "--permission-mode")).toBe("dontAsk");
  });

  it("never passes a permission bypass flag or mode", () => {
    const joined = buildClaudeArgs(VALID_OPTIONS).join(" ");

    expect(joined).not.toMatch(/bypassPermissions/i);
    expect(joined).not.toMatch(/dangerously-skip-permissions/i);
    expect(joined).not.toMatch(/allow-dangerously/i);
  });

  it("enforces blocking file-tool access outside the working directories", () => {
    const settings: unknown = JSON.parse(valueAfter(buildClaudeArgs(VALID_OPTIONS), "--settings") ?? "{}");

    expect(settings).toMatchObject({
      permissions: { blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true },
    });
  });

  it("disables inherited MCP servers", () => {
    expect(buildClaudeArgs(VALID_OPTIONS)).toContain("--strict-mcp-config");
  });

  it("passes the allowed tools, turn limit and budget", () => {
    const args = buildClaudeArgs(VALID_OPTIONS);

    expect(valueAfter(args, "--allowedTools")).toBe("Read,Edit");
    expect(valueAfter(args, "--max-turns")).toBe("10");
    expect(valueAfter(args, "--max-budget-usd")).toBe("1.5");
  });

  it("denies shell tools that are not explicitly allowed, so read-only commands cannot slip through", () => {
    expect(valueAfter(buildClaudeArgs(VALID_OPTIONS), "--disallowedTools")).toBe("Bash,PowerShell");
  });

  it("keeps a shell tool available when a scoped rule for it is allowed", () => {
    const args = buildClaudeArgs({ ...VALID_OPTIONS, allowedTools: ["Read", "Bash(npm test *)"] });

    expect(valueAfter(args, "--disallowedTools")).toBe("PowerShell");
  });

  it("omits the deny flag when every shell tool is allowed", () => {
    const args = buildClaudeArgs({ ...VALID_OPTIONS, allowedTools: ["Bash", "PowerShell"] });

    expect(args).not.toContain("--disallowedTools");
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
