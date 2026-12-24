import { readFile, rm, writeFile } from "node:fs/promises";
import { z } from "zod";

const pendingUpdateSchema = z.object({ from: z.string(), to: z.string() });

export type PendingUpdate = z.infer<typeof pendingUpdateSchema>;

export class PendingUpdateFile {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async read(): Promise<PendingUpdate | null> {
    try {
      return pendingUpdateSchema.parse(JSON.parse(await readFile(this.path, "utf8")));
    } catch {
      return null;
    }
  }

  write(update: PendingUpdate): Promise<void> {
    return writeFile(this.path, JSON.stringify(update), "utf8");
  }

  clear(): Promise<void> {
    return rm(this.path, { force: true });
  }
}
