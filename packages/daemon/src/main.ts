import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { DAEMON_METHOD_NAMES, type DaemonNotification, type SkillsReport } from "@agent-fleet/shared";
import { loadDaemonConfig, type DaemonConfig } from "./config.ts";
import { preferGitBash } from "./git-bash-path.ts";
import { systemGit } from "./git.ts";
import { DaemonAlreadyRunningError, startIpcServer, type IpcServer, type RequestHandlers } from "./ipc-server.ts";
import { RunOrchestrator } from "./orchestrator.ts";
import { RunContextWriter } from "./run-context.ts";
import { systemGatherGit } from "./run-merge.ts";
import { createRequestHandlers } from "./request-handlers.ts";
import { startClaudeRun } from "./run-executor.ts";
import { RunLog } from "./run-log.ts";
import { BUNDLED_SKILLS_DIR, DEFAULT_SKILL_NAMES, syncSkills } from "./skill-installer.ts";
import { StateStore } from "./state-store.ts";
import { DirectorySkillCatalog } from "./team.ts";
import { DataDirectoryStorage } from "./storage.ts";
import { ghIssueReader } from "./issue-source.ts";
import { prepareRunWorktree } from "./worktree-prep.ts";
import { systemLandingGit } from "./task-landing.ts";
import { deleteRunWorktree } from "./worktree-cleanup.ts";
import { computeWorktreeDiff } from "./worktree-diff.ts";
import { createCardSummarizer, createDescriptionSummarizer, createPlainSummarizer } from "./plain-summary.ts";
import { createFixTaskWriter } from "./fix-task-writer.ts";
import { createRescueWriter } from "./rescue-writer.ts";
import { ghPullRequestSource } from "./pr-source.ts";

process.env.PATH = preferGitBash(process.env.PATH, process.platform);

const EXIT_CODE_ALREADY_RUNNING = 2;
const EXIT_CODE_STARTUP_FAILURE = 1;
const SHUTDOWN_RESPONSE_GRACE_MS = 200;
const EXIT_CODE_CRASH = 70;

function createDaemonLogger(logFilePath: string) {
  const write = (level: string, message: string) => {
    const line = `${new Date().toISOString()} ${level} ${message}\n`;
    process.stderr.write(line);
    appendFileSync(logFilePath, line);
  };
  return {
    info: (message: string) => write("INFO", message),
    error: (message: string, error: unknown) => {
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      write("ERROR", `${message}: ${detail}`);
    },
  };
}

function createDeferredHandlers(orchestratorReady: Promise<RunOrchestrator>, requestShutdown: () => void): RequestHandlers {
  const handlersReady = orchestratorReady.then((orchestrator) => createRequestHandlers(orchestrator, requestShutdown));
  return Object.fromEntries(
    DAEMON_METHOD_NAMES.map((method) => [method, async (params: unknown) => (await handlersReady)[method](params)]),
  );
}

async function installDefaultSkills(config: DaemonConfig, reportError: (message: string, error: unknown) => void): Promise<SkillsReport | null> {
  if (!config.installsSkills) return null;
  const report = await syncSkills({ sourceDir: BUNDLED_SKILLS_DIR, targetDir: config.skillsDir, installMissing: DEFAULT_SKILL_NAMES });
  if (report.error) reportError(`Installing the default skills in ${report.directory} failed`, report.error);
  for (const skill of report.skills.filter((candidate) => candidate.state === "failed")) reportError(`Installing the skill ${skill.name} in ${report.directory} failed`, skill.detail);
  return report;
}

function isBrokenPipe(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EPIPE";
}

async function startDaemon(): Promise<void> {
  const config = loadDaemonConfig(process.env);
  await mkdir(config.dataDir, { recursive: true });
  const logger = createDaemonLogger(join(config.dataDir, "daemon.log"));
  const exitAfterCrash = (kind: string) => (error: unknown) => {
    if (isBrokenPipe(error)) {
      logger.error(`${kind} ignored: a client or output closed while the daemon was writing to it`, error);
      return;
    }
    logger.error(`${kind}; the daemon is exiting`, error);
    process.exit(EXIT_CODE_CRASH);
  };
  process.stderr.on("error", (error) => {
    if (!isBrokenPipe(error)) throw error;
  });
  process.on("uncaughtException", exitAfterCrash("Uncaught exception"));
  process.on("unhandledRejection", exitAfterCrash("Unhandled promise rejection"));

  let server: IpcServer | null = null;
  const notify = (notification: DaemonNotification) => server?.broadcast(notification);

  let resolveOrchestrator: (orchestrator: RunOrchestrator) => void = () => undefined;
  const orchestratorReady = new Promise<RunOrchestrator>((resolve) => {
    resolveOrchestrator = resolve;
  });

  let orchestratorForShutdown: RunOrchestrator | null = null;
  const shutdown = (reason: string) => {
    logger.info(`Shutting down: ${reason}`);
    const stopping = orchestratorForShutdown?.stopAgentsForShutdown() ?? Promise.resolve(0);
    stopping
      .then((count) => {
        if (count > 0) logger.info(`Stopped ${count} running agent(s); they continue from where they were after the restart`);
      })
      .catch((error: unknown) => logger.error("Stopping the running agents failed", error))
      .finally(() => {
        const closing = server?.close() ?? Promise.resolve();
        closing.finally(() => process.exit(0));
      });
  };
  const shutdownAfterResponding = () => setTimeout(() => shutdown("shutdown requested over IPC"), SHUTDOWN_RESPONSE_GRACE_MS);

  server = await startIpcServer(config.pipePath, createDeferredHandlers(orchestratorReady, shutdownAfterResponding), logger.error);

  // After the pipe is taken, so a second daemon never touches the skills; before the team file is
  // read, which refuses skills that are not installed.
  const skillsReport = await installDefaultSkills(config, logger.error);

  const runLog = new RunLog(join(config.dataDir, "runs"));
  await runLog.prepare();
  const orchestrator = await RunOrchestrator.create({
    store: new StateStore(join(config.dataDir, "state.json")),
    runLog,
    git: systemGit,
    startRun: startClaudeRun,
    computeWorktreeDiff,
    deleteWorktree: deleteRunWorktree,
    gather: systemGatherGit,
    autoGather: config.autoGather,
    issueReader: ghIssueReader,
    issuePollMinutes: config.issuePollMinutes,
    prepareWorktree: prepareRunWorktree,
    schedulerIntervalMs: 30_000,
    sweep: { intervalMinutes: config.sweepMinutes, stuckMinutes: config.stuckMinutes, reportsDir: join(config.dataDir, "sweeps") },
    storage: new DataDirectoryStorage({
      dataDir: config.dataDir,
      runLogDir: join(config.dataDir, "runs"),
      runContextDir: join(config.dataDir, "run-contexts"),
      tasksDir: join(config.dataDir, "tasks"),
      sweepsDir: join(config.dataDir, "sweeps"),
      daemonLogPath: join(config.dataDir, "daemon.log"),
    }),
    landingGit: systemLandingGit,
    contextFiles: new RunContextWriter(join(config.dataDir, "run-contexts")),
    skills: new DirectorySkillCatalog(config.skillsDir),
    skillsReport,
    tasksRoot: join(config.dataDir, "tasks"),
    agent: config.agent,
    maxConcurrentRuns: config.maxConcurrentRuns,
    notify,
    reportError: logger.error,
    now: () => new Date(),
    createId: randomUUID,
    summarizePlainly: createPlainSummarizer(config.agent.executable),
    summarizeDescription: createDescriptionSummarizer(config.agent.executable),
    summarizeCard: createCardSummarizer(config.agent.executable),
    writeFixTask: createFixTaskWriter(config.agent.executable),
    rescueTask: createRescueWriter(config.agent.executable),
    pullRequests: { source: ghPullRequestSource, intervalMinutes: config.pullRequestReviewMinutes, dataDir: config.dataDir },
  });
  orchestratorForShutdown = orchestrator;
  resolveOrchestrator(orchestrator);

  logger.info(`agent-fleet daemon ${process.pid} listening on ${config.pipePath}, data in ${config.dataDir}`);

  process.once("SIGINT", () => shutdown("received SIGINT"));
  process.once("SIGTERM", () => shutdown("received SIGTERM"));
}

startDaemon().catch((error: unknown) => {
  if (error instanceof DaemonAlreadyRunningError) {
    process.stderr.write(`${error.message}\n`);
    process.exit(EXIT_CODE_ALREADY_RUNNING);
  }
  process.stderr.write(`agent-fleet daemon failed to start: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(EXIT_CODE_STARTUP_FAILURE);
});
