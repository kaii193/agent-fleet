import { readFileSync } from "node:fs";
import { StateStore } from "./packages/daemon/src/state-store.ts";
const f = process.argv[2]!; const before = JSON.parse(readFileSync(f, "utf8"));
const l: any = await new StateStore(f).load(); const after = l?.state ?? l; let bad = 0;
for (const k of ["tasks", "runs", "projects"]) { const ids = new Set(after[k].map((x: any) => x.id)); const m = before[k].filter((x: any) => !ids.has(x.id)).length; bad += m; console.log(k, before[k].length, "missing", m); }
process.exit(bad ? 1 : 0);
