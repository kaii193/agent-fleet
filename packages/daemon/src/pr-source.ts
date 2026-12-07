import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import { runGit } from "./git.ts";
import { STATUS_COMMENT_MARKER, type MergeableState, type OpenPullRequest, type PullRequestSource } from "./pr-reviewer.ts";
import { summarizeChecks } from "./task-sweep.ts";

const GH_TIMEOUT_MS = 120_000;
const MAX_LISTED = 50;
const MAX_LOG_LINES = 80;
const LOG_CONTEXT_LINES = 5;
const LIST_FIELDS = "number,title,url,body,headRefName,headRefOid,baseRefName,isDraft,labels,mergeable,statusCheckRollup,files";
const FAILING_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const MERGEABLE_STATES: Record<string, MergeableState> = { MERGEABLE: "MERGEABLE", CONFLICTING: "CONFLICTING" };

const ACTIONS_RUN_PATTERN = /\/actions\/runs\/(\d+)/;
const IMPORTANT_LOG_LINE = /error|fail|exception|assert/i;
const rollupSchema = z.object({
  statusCheckRollup: z
    .array(
      z
        .object({
          name: z.string().nullish(),
          context: z.string().nullish(),
          conclusion: z.string().nullish(),
          state: z.string().nullish(),
          detailsUrl: z.string().nullish(),
          targetUrl: z.string().nullish(),
        })
        .loose(),
    )
    .nullish(),
});

export class PullRequestSourceError extends Error {
  override name = "PullRequestSourceError";
}

const checkSchema = z
  .object({ name: z.string().nullish(), context: z.string().nullish(), status: z.string().nullish(), conclusion: z.string().nullish(), state: z.string().nullish() })
  .loose();
const listSchema = z.array(
  z.object({
    number: z.number().int(),
    title: z.string(),
    url: z.string(),
    body: z.string().nullish(),
    headRefName: z.string(),
    headRefOid: z.string(),
    baseRefName: z.string(),
    isDraft: z.boolean(),
    labels: z.array(z.object({ name: z.string() }).loose()).nullish(),
    mergeable: z.string().nullish(),
    statusCheckRollup: z.array(checkSchema).nullish(),
    files: z.array(z.object({ path: z.string() }).loose()).nullish(),
  }),
);

function ghCommand(): { file: string; prefix: string[] } {
  const configured = process.env.AGENT_FLEET_GH;
  if (configured && /\.(mjs|js)$/.test(configured)) return { file: process.execPath, prefix: [configured] };
  return { file: configured ?? "gh", prefix: [] };
}

function runGh(args: readonly string[], cwd: string): Promise<string> {
  const { file, prefix } = ghCommand();
  return new Promise((resolve, reject) => {
    execFile(file, [...prefix, ...args], { cwd, timeout: GH_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        reject(new PullRequestSourceError(`gh ${args.slice(0, 2).join(" ")} failed in ${cwd}: ${(stderr || error.message).trim().slice(0, 400)}`));
        return;
      }
      resolve(stdout);
    });
  });
}

export const ghPullRequestSource: PullRequestSource = {
  async listMine(repoPath) {
    const output = await runGh(["pr", "list", "--author", "@me", "--state", "open", "--limit", String(MAX_LISTED), "--json", LIST_FIELDS], repoPath);
    const parsed = listSchema.safeParse(JSON.parse(output));
    if (!parsed.success) throw new PullRequestSourceError(`Unexpected gh pr list output in ${repoPath}: ${parsed.error.message}`);
    for (const entry of parsed.data) {
      if (entry.mergeable === "MERGEABLE" || entry.mergeable === "CONFLICTING") continue;
      entry.mergeable = (await runGh(["pr", "view", String(entry.number), "--json", "mergeable", "--jq", ".mergeable"], repoPath)).trim();
    }
    return parsed.data.map(
      (entry): OpenPullRequest => ({
        number: entry.number,
        title: entry.title,
        url: entry.url,
        body: entry.body ?? "",
        headRef: entry.headRefName,
        headSha: entry.headRefOid,
        baseRef: entry.baseRefName,
        isDraft: entry.isDraft,
        labels: (entry.labels ?? []).map((label) => label.name),
        mergeable: MERGEABLE_STATES[entry.mergeable ?? ""] ?? "UNKNOWN",
        checks: summarizeChecks(entry.statusCheckRollup ?? []),
        failingChecks: (entry.statusCheckRollup ?? [])
          .filter((check) => FAILING_CONCLUSIONS.has(check.conclusion ?? "") || FAILING_CONCLUSIONS.has(check.state ?? ""))
          .map((check) => check.name ?? check.context ?? "unnamed check"),
        files: (entry.files ?? []).map((file) => file.path),
      }),
    );
  },
  async upsertStatusComment(repoPath, number, body) {
    const existing = (await runGh(["api", "--paginate", `repos/{owner}/{repo}/issues/${number}/comments`, "--jq", `.[] | select(.body | contains("${STATUS_COMMENT_MARKER}")) | .id`], repoPath)).trim().split(/\s+/).filter(Boolean).at(-1);
    if (existing) await runGh(["api", "-X", "PATCH", `repos/{owner}/{repo}/issues/comments/${existing}`, "-f", `body=${body}`], repoPath);
    else await runGh(["api", "-X", "POST", `repos/{owner}/{repo}/issues/${number}/comments`, "-f", `body=${body}`], repoPath);
  },
  async squashMerge(repoPath, merge) {
    await runGh(["pr", "merge", merge.url, "--squash", "--match-head-commit", merge.headSha, "--subject", merge.subject, "--body", ""], repoPath);
  },
  async failureLog(repoPath, number) {
    const rollup = rollupSchema.parse(JSON.parse(await runGh(["pr", "view", String(number), "--json", "statusCheckRollup"], repoPath)));
    const failing = (rollup.statusCheckRollup ?? []).filter((check) => FAILING_CONCLUSIONS.has(check.conclusion ?? "") || FAILING_CONCLUSIONS.has(check.state ?? ""));
    const sections: string[] = [];
    for (const check of failing) {
      const name = check.name ?? check.context ?? "unnamed check";
      const link = check.detailsUrl ?? check.targetUrl ?? "";
      const runId = ACTIONS_RUN_PATTERN.exec(link)?.[1];
      if (!runId) {
        sections.push(`## ${name}\n(no GitHub Actions log: ${link || "no link"})`);
        continue;
      }
      const log = await runGh(["run", "view", runId, "--log-failed"], repoPath);
      const lines = log.split(/\r?\n/).map((line) => line.split("\t").slice(2).join("\t") || line);
      const lastProblem = lines.findLastIndex((line) => IMPORTANT_LOG_LINE.test(line));
      const end = lastProblem < 0 ? lines.length : lastProblem + LOG_CONTEXT_LINES;
      const window = lines.slice(Math.max(0, end - MAX_LOG_LINES), end);
      sections.push(`## ${name}\n${window.join("\n")}`);
    }
    return sections.join("\n\n") || "No failing check log was found.";
  },
  async writeDiff(repoPath, number, path) {
    await writeFile(path, await runGh(["pr", "diff", String(number)], repoPath), "utf8");
  },
  async fetchHead(repoPath, number) {
    await runGit(["fetch", "-q", "origin", `+pull/${number}/head:refs/agent-fleet/pr-${number}`], repoPath);
  },
};
