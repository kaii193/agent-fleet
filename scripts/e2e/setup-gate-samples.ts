import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const FAKE_GH = resolve(import.meta.dirname, "fake-gh.mjs");
export const SETUP_KEY = "[before-merge] Thêm khoá MAP_API_KEY vào .env của server staging";
export const SETUP_AFTER_WORDING = "[before-merge] Mở cổng 8443 trên server, vì sau khi deploy dịch vụ mới cần cổng này";
export const AFTER_MERGE_LOGIN = "[after-merge] Khi merge: đăng nhập trên môi trường thật";
export const NOTE = "[note] Trang cũ vẫn mở được bằng link cũ";
export const PASSING_CI = [{ name: "test", status: "COMPLETED", conclusion: "SUCCESS" }];
export const FAILING_CI = [{ name: "unit tests", status: "COMPLETED", conclusion: "FAILURE" }];
export const PENDING_CI = [{ name: "test", status: "IN_PROGRESS", conclusion: "" }];

export interface LedgerPullRequest {
  number: number;
  base: string;
  head: string;
  title: string;
  body: string;
  state: string;
  autoMerge: boolean;
  draft: boolean;
  createdAt: string;
  checks: object[];
  mergeable?: string;
  refuseWrite?: boolean;
  mergedAtCommit?: string;
}

export interface FakeRepository {
  repoPath: string;
  origin: string;
  directory: string;
}

export type Check = (name: string, passed: boolean, detail?: string) => void;

export const git = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export const urlOf = (number: number): string => `https://fake.invalid/pr/${number}`;
const asPerson = ["-c", "user.name=t", "-c", "user.email=t@example.invalid"];

export function bodyWithBoxes(boxes: readonly string[], rest = ""): string {
  return `What changes.\n\n## Cần người làm\n\nViệc agent không làm được trên máy này.\n\n${boxes.map((box) => `- [ ] ${box}`).join("\n")}\n${rest}`;
}

export function createFakeRepository(directory: string, repoPath: string): FakeRepository {
  mkdirSync(directory, { recursive: true });
  const origin = join(directory, "origin.git");
  git(directory, "init", "-q", "--bare", "-b", "main", origin);
  const seed = join(directory, "seed");
  mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n");
  writeFileSync(join(seed, "app.txt"), "base\n");
  git(seed, "add", "-A");
  git(seed, ...asPerson, "commit", "-q", "-m", "init");
  git(seed, "remote", "add", "origin", origin);
  git(seed, "push", "-q", "origin", "main");
  git(directory, "clone", "-q", origin, repoPath);
  writeFileSync(join(directory, "fake-gh-calls.log"), "");
  writeFileSync(join(directory, "fake-prs.json"), "[]");
  return { repoPath, origin, directory };
}

export function readLedger({ directory }: FakeRepository): LedgerPullRequest[] {
  return JSON.parse(readFileSync(join(directory, "fake-prs.json"), "utf8")) as LedgerPullRequest[];
}

export function changePullRequest(repository: FakeRepository, number: number, patch: Partial<LedgerPullRequest>): void {
  const ledger = readLedger(repository).map((entry) => (entry.number === number ? { ...entry, ...patch } : entry));
  writeFileSync(join(repository.directory, "fake-prs.json"), JSON.stringify(ledger, null, 2));
}

export function pullRequestIn(repository: FakeRepository, number: number): LedgerPullRequest {
  const entry = readLedger(repository).find((candidate) => candidate.number === number);
  if (!entry) throw new Error(`No pull request #${number} in the fake GitHub`);
  return entry;
}

export function openPullRequest(repository: FakeRepository, number: number, title: string, body: string, patch: Partial<LedgerPullRequest> = {}): string {
  const seed = join(repository.directory, "seed");
  const head = `feat/pr-${number}`;
  git(seed, "switch", "-q", "-c", head, "main");
  writeFileSync(join(seed, `feature-${number}.txt`), `${title}\n`);
  git(seed, "add", "-A");
  git(seed, ...asPerson, "commit", "-q", "-m", title);
  git(seed, "push", "-q", "origin", head);
  const sha = git(seed, "rev-parse", "HEAD");
  git(seed, "switch", "-q", "main");
  const entry: LedgerPullRequest = { number, base: "main", head, title, body, state: "OPEN", autoMerge: false, draft: false, createdAt: new Date().toISOString(), checks: PASSING_CI, ...patch };
  writeFileSync(join(repository.directory, "fake-prs.json"), JSON.stringify([...readLedger(repository), entry], null, 2));
  return sha;
}

export function ghCallsOf({ directory }: FakeRepository): string[] {
  const path = join(directory, "fake-gh-calls.log");
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
}
