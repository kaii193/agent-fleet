import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_SKILL_NAMES, SKILL_MARKER_FILE, syncSkills } from "../../packages/daemon/src/skill-installer.ts";
import { buildAppWhenOutdated, sleep, waitUntil, withIsolatedApp } from "../lib/app-harness.mjs";
import { deleteTemporaryFolder } from "../lib/temporary-folder.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");
const SOURCE_DIR = join(ROOT, "skills");
const SHOTS = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), "agent-fleet-optional-skill-shots-")));
const VIEWPORT = { width: 1280, height: 1400 };
const PAINT_MS = 400;
const INSTALLER = "node scripts/install.mjs";
const RESTART = 'press "Khởi động lại daemon" in the Agents tab';
const PRESS_BUTTON = "bấm **Khởi động lại daemon** trong tab Agents";
const OPTIONAL_LABEL = "skill tuỳ chọn";
const DEFAULT_LABEL = "skill mặc định";

const BUNDLED_SKILL_NAMES = readdirSync(SOURCE_DIR).filter((name) => name.startsWith("af-"));
const OPTIONAL_SKILL_NAMES = BUNDLED_SKILL_NAMES.filter((name) => !DEFAULT_SKILL_NAMES.includes(name));

const INSTALLER_LINES = [
  { purpose: "the source is the repository's skills folder", pattern: /const sourceDir = join\(repoRoot, "skills"\)/ },
  { purpose: "every af- folder in it is listed", pattern: /const everySkill = readdirSync\(sourceDir\)\.filter\(\(name\) => name\.startsWith\("af-"\)\)/ },
  { purpose: "all of them are installed when missing", pattern: /syncSkills\(\{.*installMissing: everySkill/ },
];

const README_ROWS = [
  { file: "README.md", firstCell: "App báo bạn đã sửa một skill" },
  { file: "README.md", firstCell: "App báo không biết một skill có bị sửa hay không" },
  { file: "skills/README.md", firstCell: "Bạn đã sửa" },
  { file: "skills/README.md", firstCell: "Không rõ nguồn gốc" },
];

interface Page {
  evaluate: (expression: string) => Promise<any>;
  exists: (testId: string) => Promise<boolean>;
  click: (testId: string) => Promise<void>;
  shoot: (name: string) => Promise<void>;
}

interface KeptGroup {
  names: string[];
  isDefault: boolean;
  isOriginUnknown: boolean;
}

const results: boolean[] = [];
function check(name: string, passed: boolean, detail = ""): void {
  results.push(passed);
  console.log(`${passed ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

function keptGroups(size: number): KeptGroup[] {
  const defaults = DEFAULT_SKILL_NAMES.toSorted();
  return [
    { names: defaults.slice(0, size), isDefault: true, isOriginUnknown: false },
    { names: OPTIONAL_SKILL_NAMES.slice(0, size), isDefault: false, isOriginUnknown: false },
    { names: defaults.slice(size, size * 2), isDefault: true, isOriginUnknown: true },
    { names: OPTIONAL_SKILL_NAMES.slice(size, size * 2), isDefault: false, isOriginUnknown: true },
  ];
}

function putKeptCopy(skillsDir: string, name: string, isOriginUnknown: boolean): void {
  mkdirSync(join(skillsDir, name));
  writeFileSync(join(skillsDir, name, "SKILL.md"), `---\nname: ${name}\ndescription: mine\n---\nmy own rules\n`);
  if (!isOriginUnknown) writeFileSync(join(skillsDir, name, SKILL_MARKER_FILE), JSON.stringify({ hash: "hash of an older version" }));
}

function defaultMessage({ names, isOriginUnknown }: KeptGroup, skillsDir: string): string {
  const list = names.join(", ");
  if (names.length === 1) {
    const reason = isOriginUnknown ? `Agent Fleet cannot tell whether ${list} was changed, so it kept the existing copy.` : `You changed ${list}, so Agent Fleet kept your version.`;
    return `${reason} A new version is available: delete ${skillsDir}\\${list} and ${RESTART} to take it.`;
  }
  const reason = isOriginUnknown ? `Agent Fleet cannot tell whether ${list} were changed, so it kept the existing copies.` : `You changed ${list}, so Agent Fleet kept your versions.`;
  return `${reason} New versions are available: to take one, delete the folder with its name in ${skillsDir} and ${RESTART}.`;
}

function checkMessage(scene: string, group: KeptGroup, messages: string[], skillsDir: string): void {
  const label = `${scene}: ${group.isOriginUnknown ? "unknown-origin" : "edited"} ${group.isDefault ? "default" : "optional"}`;
  const message = messages.find((text) => text.includes(`${group.isOriginUnknown ? "whether" : "You changed"} ${group.names.join(", ")}`)) ?? "";
  console.log(`   [${label}] ${message || "no message of its own"}`);
  if (group.isDefault) {
    check(`${label}: the message is word for word the expected one, and names the restart button`, message === defaultMessage(group, skillsDir));
    return;
  }
  const deleteAt = message.indexOf("delete ");
  const saysDeleteThenInstall = deleteAt >= 0 && message.indexOf(INSTALLER) > deleteAt && message.includes(skillsDir);
  check(`${label}: the message says to delete the folder, then run ${INSTALLER}, and not to press the restart button`, saysDeleteThenInstall && !message.includes(RESTART));
}

async function checkNotice(scene: string, groupSize: number): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), "agent-fleet-optional-advice-"));
  const skillsDir = join(home, "skills");
  mkdirSync(skillsDir);
  const groups = keptGroups(groupSize);
  for (const { names, isOriginUnknown } of groups) names.forEach((name) => putKeptCopy(skillsDir, name, isOriginUnknown));
  const showNotice = async ({ page }: { page: Page }) => {
    await page.click("tab-agents");
    await waitUntil("the update notice", () => page.exists("skill-updates"));
    await sleep(PAINT_MS);
    const messages: string[] = await page.evaluate(`[...document.querySelectorAll('[data-testid="skill-updates"] span')].map((span) => span.textContent)`);
    check(`${scene}: one message per group`, messages.length === groups.length, `${messages.length} messages`);
    for (const group of groups) checkMessage(scene, group, messages, skillsDir);
    const isWhole: boolean = await page.evaluate(`(() => { const notice = document.querySelector('[data-testid="skill-updates"] .skills-notice'); return notice.scrollHeight <= notice.clientHeight; })()`);
    check(`${scene}: the screenshot shows the whole notice`, isWhole);
    await page.shoot(`agents-${scene.replaceAll(" ", "-")}`);
  };
  try {
    await withIsolatedApp({ name: "optional-advice", projects: [], createState: () => ({ runs: [] }), shotsDir: SHOTS, viewport: VIEWPORT, environment: { AGENT_FLEET_SKILLS_DIR: skillsDir } }, showNotice);
  } finally {
    await deleteTemporaryFolder(home);
  }
}

async function checkInstaller(): Promise<void> {
  const lines = readFileSync(join(ROOT, "scripts", "install.mjs"), "utf8").split(/\r?\n/);
  for (const { purpose, pattern } of INSTALLER_LINES) {
    const index = lines.findIndex((line) => pattern.test(line));
    check(`scripts/install.mjs, read only: ${purpose}`, index >= 0, index >= 0 ? `line ${index + 1}: ${lines[index]?.trim()}` : "line not found");
  }
  const targetDir = mkdtempSync(join(tmpdir(), "agent-fleet-installer-sync-"));
  try {
    const { skills } = await syncSkills({ sourceDir: SOURCE_DIR, targetDir, installMissing: BUNDLED_SKILL_NAMES });
    const installed = OPTIONAL_SKILL_NAMES.filter((name) => skills.some((skill) => skill.name === name && skill.state === "installed") && existsSync(join(targetDir, name, "SKILL.md")));
    check("the same sync call on an empty temporary folder installs every optional skill", installed.length > 0 && installed.length === OPTIONAL_SKILL_NAMES.length, installed.join(", "));
  } finally {
    await deleteTemporaryFolder(targetDir);
  }
}

function checkReadmeRow(file: string, firstCell: string): void {
  const lines = readFileSync(join(ROOT, file), "utf8").split(/\r?\n/);
  const index = lines.findIndex((line) => line.startsWith(`| ${firstCell}`));
  const row = lines[index] ?? "";
  console.log(`   ${file}:${index + 1} ${row}`);
  const defaultAt = row.indexOf(DEFAULT_LABEL);
  const optionalAt = row.indexOf(OPTIONAL_LABEL);
  const defaultAdvice = row.slice(defaultAt, optionalAt);
  const optionalAdvice = row.slice(optionalAt);
  const hasBoth = defaultAt >= 0 && optionalAt > defaultAt;
  check(`${file}, row "${firstCell}": default skills are told to press the restart button`, hasBoth && defaultAdvice.includes(PRESS_BUTTON) && !defaultAdvice.includes(INSTALLER));
  check(`${file}, row "${firstCell}": optional skills are told to run ${INSTALLER}`, hasBoth && optionalAdvice.includes(INSTALLER) && !optionalAdvice.includes(PRESS_BUTTON));
}

await buildAppWhenOutdated();
await checkNotice("one of each", 1);
await checkNotice("several of each", 2);
await checkInstaller();
for (const { file, firstCell } of README_ROWS) checkReadmeRow(file, firstCell);

const failed = results.filter((passed) => !passed).length;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${results.length - failed} of ${results.length} checks passed; screenshots in ${SHOTS}`);
process.exit(failed === 0 ? 0 : 1);
