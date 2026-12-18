export const ANY_COMMAND = "*";

// Only what would bypass Agent Fleet's own committing, landing and review is denied. Commands that
// read the repository's state (git fetch, git branch, git remote, git config, git log, git diff)
// stay open: agents need them to see where they are, and denying them cost dozens of blocked calls.
const COMMANDS_AGENT_FLEET_OWNS = [
  "git add",
  "git commit",
  "git push",
  "git pull",
  "git reset",
  "git restore",
  "git checkout",
  "git switch",
  "git merge",
  "git rebase",
  "git cherry-pick",
  "git revert",
  "git tag",
  "git stash",
  "git clean",
  "git rm",
  "git mv",
  "git worktree",
  "gh",
];

export interface BashRules {
  allowed: string[];
  denied: string[];
}

export function bashRulesFor(commands: readonly string[]): BashRules {
  const denied = COMMANDS_AGENT_FLEET_OWNS.map((command) => `Bash(${command}:*)`);
  if (commands.includes(ANY_COMMAND)) return { allowed: ["Bash"], denied };
  return { allowed: commands.map(toAllowRule), denied };
}

// Claude Code matches "Bash(cmd:*)" on whole words, so "python scripts/:*" never matches
// "python scripts/check.py"; a directory prefix needs the glob form instead.
function toAllowRule(command: string): string {
  return command.endsWith("/") ? `Bash(${command}*)` : `Bash(${command}:*)`;
}

export function describeAnyCommand(): string {
  return `You may run any shell command from the current directory, except the commands agent-fleet runs itself: ${COMMANDS_AGENT_FLEET_OWNS.map((command) => `\`${command}\``).join(", ")}. Read-only git such as \`git status\`, \`git diff\`, \`git log\` and \`git show\` is fine. Never run a command that changes anything outside this worktree, a server or a shared database.`;
}
