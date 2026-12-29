import { describe, expect, it } from "vitest";
import { gateCommandsProving, leavesNamedCheckUncovered } from "../src/fleet-run-criteria.ts";

const ALL_TESTS_PASS = "All tests pass — Proof: `pnpm test`";
const LINT_IS_CLEAN = "Lint is clean — Proof: `pnpm lint`";
const TYPECHECK_IS_CLEAN = "Typecheck is clean — Proof: `pnpm typecheck`";

function judge(criterion: string, gates: string[]) {
  const found = { judged: gateCommandsProving(criterion, gates), isUncovered: leavesNamedCheckUncovered(criterion, gates) };
  console.log(`gates: ${gates.join(", ")} → judged from ${JSON.stringify(found.judged)}, uncovered: ${found.isUncovered}`);
  return found;
}

describe("\"All tests pass\" next to a gate that may run tests in a folder named for a build or a linter", () => {
  it.each(["ctest --test-dir build", "make -C build check", "node --test packages/lint-rules/"])("is left to the developer and QC: %s", (gate) => {
    expect(judge(ALL_TESTS_PASS, ["pnpm test", gate])).toEqual({ judged: [], isUncovered: true });
  });
});

describe("\"All tests pass\" next to another gate", () => {
  it.each([
    "pnpm --filter lint check",
    "npm --prefix build run check",
    "make lint check",
    "make run build",
    "pnpm check build",
    "pnpm lint-and-test",
    "pnpm testAndLint",
    "pnpm exec vitest run lint",
    "pnpm --unknown lint",
    "node -r ./build check.js",
    "docker build --target test .",
    "docker build --target=unit-test .",
    "./build.sh test",
    "./build.sh --test",
    "./build.sh -p test",
    "python build.py test",
    "node scripts/build.mjs test",
    "TARGET=test ./build.sh",
    "make build TARGET=test",
    "pnpm build test",
  ])("is left to the developer and QC when the gate may run tests: %s", (gate) => {
    expect(judge(ALL_TESTS_PASS, ["pnpm test", gate])).toEqual({ judged: [], isUncovered: true });
  });

  it.each([
    "pnpm --filter @x/test lint",
    "pnpm -r typecheck",
    "pnpm lint:tests",
    "make -j 4 lint",
    "turbo run lint build",
    "node scripts/lint.mjs",
    "cargo build --locked",
    "cd web && pnpm build",
    "docker build -t app:latest .",
    "docker build -f test/Dockerfile .",
    "NODE_ENV=test pnpm build",
    "pnpm --filter test build",
    "make -C test build",
    "make lint:tests build",
    "pnpm exec eslint src test",
  ])("is judged from the test gate when the other runs no tests: %s", (gate) => {
    expect(judge(ALL_TESTS_PASS, ["pnpm test", gate])).toEqual({ judged: ["pnpm test"], isUncovered: false });
  });
});

describe("\"Lint is clean\" next to another gate", () => {
  it.each([
    "pnpm --unknown lint",
    "nx run app:lint",
    "docker compose run web pnpm lint",
    "nx run-many --target=lint",
    "nx affected --targets=lint,build",
    "nx run-many -t lint",
    "docker build --target lint .",
    "docker build --target=lint .",
    "./build.sh lint",
    "./test.sh lint",
    "TARGET=lint ./build.sh",
    "make build TARGET=lint",
  ])("is left to the developer and QC when the gate may lint too: %s", (gate) => {
    expect(judge(LINT_IS_CLEAN, ["pnpm lint", gate])).toEqual({ judged: [], isUncovered: true });
  });

  it.each(["node --test packages/lint-rules/", "pnpm --filter lint build", "pnpm --filter=lint build", "make -C lint build"])("is judged from the lint gate when only a folder is named for a linter: %s", (gate) => {
    expect(judge(LINT_IS_CLEAN, ["pnpm lint", gate])).toEqual({ judged: ["pnpm lint"], isUncovered: false });
  });
});

describe("\"Typecheck is clean\" next to another gate", () => {
  it.each(["nx run-many --target=typecheck", "docker build --target typecheck .", "./lint.sh typecheck", "pnpm exec vitest run --typecheck"])("is left to the developer and QC when the gate may check types too: %s", (gate) => {
    expect(judge(TYPECHECK_IS_CLEAN, ["pnpm typecheck", gate])).toEqual({ judged: [], isUncovered: true });
  });

  it.each(["pnpm lint", "docker build ."])("is judged from the typecheck gate when the other checks no types: %s", (gate) => {
    expect(judge(TYPECHECK_IS_CLEAN, ["pnpm typecheck", gate])).toEqual({ judged: ["pnpm typecheck"], isUncovered: false });
  });
});
