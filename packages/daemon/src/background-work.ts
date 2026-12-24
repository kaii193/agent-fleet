interface WorkEntry {
  taskId: string | null;
}

export class BackgroundWork {
  private readonly entries = new Set<WorkEntry>();

  track<T>(work: Promise<T>, taskId: string | null = null): Promise<T> {
    const entry = { taskId };
    this.entries.add(entry);
    const finish = () => void this.entries.delete(entry);
    work.then(finish, finish);
    return work;
  }

  isEmpty(): boolean {
    return this.entries.size === 0;
  }

  taskIds(): string[] {
    return [...this.entries].flatMap(({ taskId }) => (taskId ? [taskId] : []));
  }
}
