import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Run, Task } from "@agent-fleet/shared";
import { runGit, systemGit } from "../../src/git.ts";
import type { DaemonState } from "../../src/state-store.ts";
import { deleteRunWorktree } from "../../src/worktree-cleanup.ts";
import { prepareRunWorktree, runWorktreePath } from "../../src/worktree-prep.ts";
import { createFleetIn, createStateWithTasks, type FleetOverrides } from "./fleet.ts";

const COMMIT_IDENTITY = ["-c", "user.name=test", "-c", "user.email=test@example.invalid"];

let openings = 0;

export const tasksRootOf = (work: string): string => join(work, "tasks");

// Not rmSync: on Windows it ignores maxRetries for EPERM, so it fails at once while a process that is
// just ending still has the folder open. The retries end before the 10 seconds a hook may take.
export const removeFolder = (path: string): Promise<void> => rm(path, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });

export async function createStateWithRepository(work: string, gates: string[] = []): Promise<DaemonState> {
  const repoPath = join(work, "demo");
  await mkdir(repoPath, { recursive: true });
  await runGit(["init", "-q", "-b", "main"], repoPath);
  await writeFile(join(repoPath, "README.md"), "base\n");
  await runGit(["add", "README.md"], repoPath);
  await runGit([...COMMIT_IDENTITY, "commit", "-q", "-m", "init"], repoPath);
  const state = await createStateWithTasks(tasksRootOf(work), [{}]);
  return {
    ...state,
    tasks: [],
    runs: [],
    projects: [{ id: "p1", name: "demo", repoPath }],
    repositorySettings: state.repositorySettings.map((settings) => ({ ...settings, gates })),
  };
}

export async function openFleet(work: string, state: DaemonState, overrides: FleetOverrides = {}) {
  const opening = ++openings;
  let id = 0;
  let saved = structuredClone(state);
  const fleet = await createFleetIn(tasksRootOf(work), {
    store: { load: async () => structuredClone(state), save: async (next) => void (saved = structuredClone(next)) },
    git: systemGit,
    prepareWorktree: prepareRunWorktree,
    deleteWorktree: deleteRunWorktree,
    createId: () => `open${opening}-${++id}`,
    ...overrides,
  });
  const runs = (role: Run["role"]): Run[] => fleet.orchestrator.listRuns().filter((run) => run.role === role);
  return {
    ...fleet,
    runs,
    savedNow: () => structuredClone(saved),
    worktreeOf: (run: Run) => runWorktreePath(join(work, "demo"), run.worktreeName),
    task: (): Task => {
      const [first] = fleet.orchestrator.listTasks();
      if (!first) throw new Error("The task is gone");
      return first;
    },
    run: (role: Run["role"], index: number): Run => {
      const found = runs(role).at(index);
      if (!found) throw new Error(`There is no ${role} run ${index}`);
      return found;
    },
    sessionStarts: (index: number) => {
      const started = fleet.started[index];
      if (!started) throw new Error(`Agent ${index} did not start`);
      started.input.onEvent({ kind: "session-started", sessionId: `s${index}`, cwd: started.input.cwd, model: "fake" });
    },
  };
}

export type ReopenableFleet = Awaited<ReturnType<typeof openFleet>>;
