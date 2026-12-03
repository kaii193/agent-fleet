import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";

export const MASKED_SECRET = "[redacted]";

const MIN_SECRET_LENGTH = 8;
const ENV_LINE_PATTERN = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_.]*\s*=\s*(.*?)\s*$/;
const QUOTED_VALUE_PATTERN = /^(["'])(.*)\1$/;

export function readEnvValues(text: string): string[] {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("#"))
    .map((line) => ENV_LINE_PATTERN.exec(line)?.[1] ?? "")
    .map((value) => QUOTED_VALUE_PATTERN.exec(value)?.[2] ?? value)
    .filter((value) => value.length >= MIN_SECRET_LENGTH);
}

export function isEnvFile(linkPath: string): boolean {
  return basename(linkPath).startsWith(".env");
}

export async function readLinkedEnvValues(repoPath: string, linkPaths: readonly string[]): Promise<string[]> {
  const values: string[] = [];
  for (const linkPath of linkPaths.filter(isEnvFile)) {
    try {
      values.push(...readEnvValues(await readFile(join(repoPath, linkPath), "utf8")));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
  }
  return values;
}

export class SecretMask {
  private secrets: string[] = [];

  replace(values: readonly string[]): void {
    this.secrets = [...new Set(values)].sort((left, right) => right.length - left.length);
  }

  mask(text: string): string {
    return this.secrets.reduce((masked, secret) => masked.replaceAll(secret, MASKED_SECRET), text);
  }

  maskStrings<T>(value: T): T {
    if (this.secrets.length === 0) return value;
    return JSON.parse(JSON.stringify(value), (_key, field: unknown) => (typeof field === "string" ? this.mask(field) : field)) as T;
  }
}
