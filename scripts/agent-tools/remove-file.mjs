import { existsSync, rmSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

const WORKTREE_MARKER = `${sep}.claude${sep}worktrees${sep}`;
const PROTECTED_NAMES = new Set([".git", ".env"]);
const cwd = process.cwd();
const targets = process.argv.slice(2);

if (!cwd.includes(WORKTREE_MARKER)) {
  console.error(`remove-file only runs inside an agent worktree; current directory is ${cwd}`);
  process.exit(2);
}
if (targets.length === 0) {
  console.error("usage: node remove-file.mjs <path inside this worktree>...");
  process.exit(2);
}

let failures = 0;
for (const target of targets) {
  const absolute = resolve(cwd, target);
  const inside = relative(cwd, absolute);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) {
    console.error(`refused ${target}: it is outside this worktree`);
    failures += 1;
    continue;
  }
  if (inside.split(sep).some((part) => PROTECTED_NAMES.has(part)) || PROTECTED_NAMES.has(basename(absolute))) {
    console.error(`refused ${target}: .git and .env are never removed`);
    failures += 1;
    continue;
  }
  if (!existsSync(absolute)) {
    console.error(`not found: ${target}`);
    failures += 1;
    continue;
  }
  rmSync(absolute, { recursive: statSync(absolute).isDirectory(), force: false });
  console.log(`removed ${inside}`);
}
process.exit(failures === 0 ? 0 : 1);
