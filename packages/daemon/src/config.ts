import { homedir, userInfo } from "node:os";
import { join } from "node:path";
import { buildDaemonPipePath } from "@agent-fleet/shared";
import { z } from "zod";
import type { AgentSettings } from "./orchestrator.ts";

export interface DaemonConfig {
  dataDir: string;
  skillsDir: string;
  // A daemon with a data folder of its own (a check, an agent's own daemon) must not write into the
  // user's real skills unless it names a skills folder too.
  installsSkills: boolean;
  pipePath: string;
  maxConcurrentRuns: number;
  autoGather: boolean;
  issuePollMinutes: number;
  sweepMinutes: number;
  stuckMinutes: number;
  pullRequestReviewMinutes: number;
  agent: AgentSettings;
}

export class InvalidDaemonConfigError extends Error {
  override name = "InvalidDaemonConfigError";
}

const DEFAULT_MAX_CONCURRENT_RUNS = 2;
const MAX_CONCURRENT_RUNS_LIMIT = 16;
const DEFAULT_ISSUE_POLL_MINUTES = 5;
const MAX_ISSUE_POLL_MINUTES = 1440;
const DEFAULT_SWEEP_MINUTES = 5;
const DEFAULT_PR_REVIEW_MINUTES = 5;
const DEFAULT_STUCK_MINUTES = 20;
const MAX_SWEEP_MINUTES = 1440;
const DEFAULT_CLAUDE_EXECUTABLE = "claude";
const DEFAULT_ALLOWED_TOOLS = ["Read", "Glob", "Grep", "Edit", "Write"] as const;

const environmentSchema = z.object({
  LOCALAPPDATA: z.string().min(1).optional(),
  AGENT_FLEET_DATA_DIR: z.string().min(1).optional(),
  AGENT_FLEET_SKILLS_DIR: z.string().min(1).optional(),
  AGENT_FLEET_PIPE: z.string().min(1).optional(),
  AGENT_FLEET_MAX_CONCURRENT: z.coerce.number().int().min(1).max(MAX_CONCURRENT_RUNS_LIMIT).optional(),
  AGENT_FLEET_CLAUDE: z.string().min(1).optional(),
  AGENT_FLEET_MODEL: z.string().min(1).optional(),
  AGENT_FLEET_MAX_TURNS: z.coerce.number().int().min(1).optional(),
  AGENT_FLEET_MAX_BUDGET_USD: z.coerce.number().positive().optional(),
  AGENT_FLEET_AUTO_GATHER: z.enum(["0", "1"]).optional(),
  AGENT_FLEET_ISSUE_POLL_MINUTES: z.coerce.number().int().min(0).max(MAX_ISSUE_POLL_MINUTES).optional(),
  AGENT_FLEET_SWEEP_MINUTES: z.coerce.number().int().min(0).max(MAX_SWEEP_MINUTES).optional(),
  AGENT_FLEET_PR_REVIEW_MINUTES: z.coerce.number().int().min(0).max(MAX_SWEEP_MINUTES).optional(),
  AGENT_FLEET_STUCK_MINUTES: z.coerce.number().int().min(1).max(MAX_SWEEP_MINUTES).optional(),
});

export function loadDaemonConfig(environment: NodeJS.ProcessEnv): DaemonConfig {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) throw new InvalidDaemonConfigError(`Invalid agent-fleet environment: ${parsed.error.message}`);
  const env = parsed.data;
  const localAppData = env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");

  return {
    dataDir: env.AGENT_FLEET_DATA_DIR ?? join(localAppData, "agent-fleet"),
    skillsDir: env.AGENT_FLEET_SKILLS_DIR ?? join(homedir(), ".claude", "skills"),
    installsSkills: env.AGENT_FLEET_SKILLS_DIR !== undefined || env.AGENT_FLEET_DATA_DIR === undefined,
    pipePath: env.AGENT_FLEET_PIPE ?? buildDaemonPipePath(userInfo().username),
    maxConcurrentRuns: env.AGENT_FLEET_MAX_CONCURRENT ?? DEFAULT_MAX_CONCURRENT_RUNS,
    autoGather: env.AGENT_FLEET_AUTO_GATHER !== "0",
    issuePollMinutes: env.AGENT_FLEET_ISSUE_POLL_MINUTES ?? DEFAULT_ISSUE_POLL_MINUTES,
    sweepMinutes: env.AGENT_FLEET_SWEEP_MINUTES ?? DEFAULT_SWEEP_MINUTES,
    pullRequestReviewMinutes: env.AGENT_FLEET_PR_REVIEW_MINUTES ?? DEFAULT_PR_REVIEW_MINUTES,
    stuckMinutes: env.AGENT_FLEET_STUCK_MINUTES ?? DEFAULT_STUCK_MINUTES,
    agent: {
      executable: env.AGENT_FLEET_CLAUDE ?? DEFAULT_CLAUDE_EXECUTABLE,
      allowedTools: DEFAULT_ALLOWED_TOOLS,
      maxTurns: env.AGENT_FLEET_MAX_TURNS ?? null,
      maxBudgetUsd: env.AGENT_FLEET_MAX_BUDGET_USD ?? null,
      model: env.AGENT_FLEET_MODEL ?? null,
    },
  };
}
