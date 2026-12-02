import type { Task } from "@agent-fleet/shared";

function collect(tasks: readonly Task[], taskId: string, next: (task: Task, byId: ReadonlyMap<string, Task>) => readonly Task[]): Task[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const start = byId.get(taskId);
  if (!start) return [];
  const found = new Map<string, Task>([[start.id, start]]);
  const queue = [start];
  for (let current = queue.shift(); current; current = queue.shift()) {
    for (const neighbour of next(current, byId)) {
      if (found.has(neighbour.id)) continue;
      found.set(neighbour.id, neighbour);
      queue.push(neighbour);
    }
  }
  return [...found.values()];
}

export function startGroupFor(tasks: readonly Task[], taskId: string): Task[] {
  return collect(tasks, taskId, (task, byId) =>
    task.dependsOn.map((dependencyId) => byId.get(dependencyId)).filter((dependency): dependency is Task => dependency?.stage === "on-hold"),
  );
}

export function holdGroupFor(tasks: readonly Task[], taskId: string): Task[] {
  return collect(tasks, taskId, (task) => tasks.filter((candidate) => candidate.stage === "backlog" && !candidate.integrationBranch && candidate.dependsOn.includes(task.id)));
}
