import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { criterionProofsOf } from "@agent-fleet/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFleetIn, createTask, settle } from "./fixtures/fleet.ts";

let tasksRoot = "";

beforeEach(async () => {
  tasksRoot = await mkdtemp(join(tmpdir(), "agent-fleet-qc-prompt-"));
});

afterEach(() => rm(tasksRoot, { recursive: true, force: true }));

async function qcPrompt(): Promise<string> {
  const { orchestrator, started } = await createFleetIn(tasksRoot);
  await createTask(orchestrator);
  for (let attempt = 0; attempt < 100 && !started[0]; attempt++) await settle();
  started[0]?.succeed();
  for (let attempt = 0; attempt < 100 && !started[1]; attempt++) await settle();
  return started[1]?.input.prompt ?? "";
}

describe("the prompt of a QC run", () => {
  it("says how to write the path on the Tệp line, with an example Agent Fleet can read", async () => {
    const prompt = await qcPrompt();
    expect(prompt).toContain("You are the verifier for agent-fleet task");
    const instruction = prompt.split("\n").find((line) => line.startsWith("`**Tệp:**`")) ?? "";
    expect(instruction).toContain("on a line of its own");
    expect(instruction).toContain("relative to the task folder, starting with `qc/`");
    expect(instruction).toContain("never an absolute path");
    const example = /Example: (\*\*Tệp:\*\* .+)$/.exec(instruction)?.[1] ?? "";
    expect(example).toBe("**Tệp:** qc/1-check.txt");
    expect(criterionProofsOf(`### 1. It works\n\n**Kết quả:** Đạt\n\n${example}\n`)[0]?.files).toEqual(["qc/1-check.txt"]);
  });
});
