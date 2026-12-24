import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkDaemon } from "./setup-gate-daemon.ts";
import type { Check } from "./setup-gate-samples.ts";

const shotsDir = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-setup-gate-shots-")));
const results: boolean[] = [];
const check: Check = (name, passed, detail = "") => {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const { checkApp } = await import("./setup-gate-app.ts");
await checkApp(check, shotsDir);
await checkDaemon(check);
const failed = results.filter((passed) => !passed).length;
console.log(`${results.length - failed}/${results.length} checks passed; screenshots in ${shotsDir}`);
process.exit(failed > 0 ? 1 : 0);
