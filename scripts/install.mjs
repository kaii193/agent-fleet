// One command to make this machine ready for Agent Fleet:
//   node scripts/install.mjs            do it
//   node scripts/install.mjs --dry-run  only say what it would do
// It copies the af- skills into ~/.claude/skills, registers the agent-fleet MCP server for
// Claude Code (user scope) and for every Claude Desktop config it finds, and checks the tools
// the daemon needs. Running it again is safe: it overwrites the skills and the agent-fleet entry only.
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DRY_RUN = process.argv.includes("--dry-run");
const FORCE_SOURCE = process.argv.includes("--source");
const SERVER_NAME = "agent-fleet";
const MIN_NODE_MAJOR = 24;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const home = homedir();
const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");

const problems = [];
const say = (line) => console.log(line);
const act = (line) => say(`${DRY_RUN ? "[dry-run] would " : ""}${line}`);

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: process.platform === "win32" });
  return { ok: result.status === 0, output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

function checkTools() {
  say("1. Checking tools");
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < MIN_NODE_MAJOR) {
    // Claude Desktop is pointed at this very node, so stop before writing anything.
    console.error(`Node ${process.versions.node} is too old: install Node ${MIN_NODE_MAJOR} or later, then run this again. Nothing was changed.`);
    process.exit(1);
  }
  say(`   node ${process.versions.node}`);
  const claude = run("claude", ["--version"]);
  if (claude.ok) say(`   claude ${claude.output.split("\n")[0]}`);
  else problems.push("Claude Code (`claude`) is not on PATH: install it and sign in.");
  const gh = run("gh", ["auth", "status"]);
  if (gh.ok) say("   gh signed in");
  else problems.push("GitHub CLI is missing or not signed in: run `gh auth login`.");
  return claude.ok;
}

function installSkills() {
  say("2. Installing skills");
  const source = join(repoRoot, "skills");
  const target = join(home, ".claude", "skills");
  const skills = readdirSync(source, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name.startsWith("af-"));
  if (!DRY_RUN) mkdirSync(target, { recursive: true });
  for (const skill of skills) {
    act(`copy ${skill.name} → ${join(target, skill.name)}`);
    if (!DRY_RUN) cpSync(join(source, skill.name), join(target, skill.name), { recursive: true, force: true });
  }
}

function findMcpServer() {
  const installed = join(localAppData, "Programs", "Agent Fleet", "resources", "services", "mcp.mjs");
  if (!FORCE_SOURCE && existsSync(installed)) return installed;
  return join(repoRoot, "packages", "mcp", "src", "main.ts");
}

function registerClaudeCode(mcpPath, claudeAvailable) {
  say("3. Registering the MCP server for Claude Code");
  if (!claudeAvailable) {
    say("   skipped: `claude` is not on PATH");
    return;
  }
  act(`run: claude mcp add --scope user ${SERVER_NAME} -- node "${mcpPath}"`);
  if (DRY_RUN) return;
  run("claude", ["mcp", "remove", "--scope", "user", SERVER_NAME]);
  // With shell: true on Windows the arguments are joined into one command line, so a path with
  // spaces ("Agent Fleet") needs its own quotes there.
  const pathArgument = process.platform === "win32" ? `"${mcpPath}"` : mcpPath;
  const added = run("claude", ["mcp", "add", "--scope", "user", SERVER_NAME, "--", "node", pathArgument]);
  if (!added.ok) problems.push(`claude mcp add failed: ${added.output}`);
}

function desktopConfigs() {
  const found = [join(appData, "Claude", "claude_desktop_config.json")];
  const storeRoot = join(localAppData, "Claude-Data");
  if (existsSync(storeRoot)) {
    for (const entry of readdirSync(storeRoot, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith("claude_")) found.push(join(storeRoot, entry.name, "claude_desktop_config.json"));
    }
  }
  return found.filter((path) => existsSync(path));
}

function claudeDesktopIsRunning() {
  if (process.platform !== "win32") return false;
  const list = run("tasklist", ["/FI", "\"IMAGENAME eq Claude.exe\"", "/NH"]);
  return list.ok && /claude\.exe/i.test(list.output);
}

function registerClaudeDesktop(mcpPath) {
  say("4. Registering the MCP server for Claude Desktop");
  // A running Claude Desktop can write its config back when it quits, losing this change.
  if (!DRY_RUN && claudeDesktopIsRunning()) {
    problems.push("Claude Desktop is running, so its config was left untouched: quit it completely (tray icon → Quit), then run this again.");
    return;
  }
  const entry = { command: process.execPath, args: [mcpPath] };
  const configs = desktopConfigs();
  if (configs.length === 0) {
    say("   no claude_desktop_config.json found. Open Claude Desktop → Settings → Desktop app → Edit config once, then run this again, or add by hand:");
    say(`   "${SERVER_NAME}": ${JSON.stringify(entry)}`);
    return;
  }
  for (const path of configs) {
    let config;
    try {
      config = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    } catch (error) {
      problems.push(`${path} is not valid JSON, left untouched: ${error.message}`);
      continue;
    }
    act(`set mcpServers.${SERVER_NAME} in ${path} (backup: ${path}.bak)`);
    if (DRY_RUN) continue;
    copyFileSync(path, `${path}.bak`);
    config.mcpServers = { ...config.mcpServers, [SERVER_NAME]: entry };
    writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  }
}

const claudeAvailable = checkTools();
installSkills();
const mcpPath = findMcpServer();
say(`   MCP server: ${mcpPath}`);
registerClaudeCode(mcpPath, claudeAvailable);
registerClaudeDesktop(mcpPath);

say("");
if (problems.length > 0) {
  say("Fix these, then run the script again:");
  for (const problem of problems) say(`- ${problem}`);
  process.exitCode = 1;
} else {
  say("Done. Next:");
  say("- Open Claude Desktop; Settings → Desktop app should show agent-fleet as Running.");
  say("- Open the Agent Fleet app (it starts the daemon).");
  say('- In Claude Code, say "setup agent fleet" to teach the fleet how your product runs.');
}
