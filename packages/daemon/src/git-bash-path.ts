import { existsSync } from "node:fs";
import { delimiter } from "node:path";

const GIT_SHELL_DIRECTORIES = ["C:\\Program Files\\Git\\usr\\bin", "C:\\Program Files\\Git\\bin"];

export function preferGitBash(path: string | undefined, platform: NodeJS.Platform, directoryExists: (directory: string) => boolean = existsSync): string | undefined {
  if (platform !== "win32") return path;
  const gitDirectories = GIT_SHELL_DIRECTORIES.filter(directoryExists);
  if (gitDirectories.length === 0) return path;
  const others = (path ?? "").split(delimiter).filter((entry) => entry && !gitDirectories.some((directory) => directory.toLowerCase() === entry.toLowerCase()));
  return [...gitDirectories, ...others].join(delimiter);
}
