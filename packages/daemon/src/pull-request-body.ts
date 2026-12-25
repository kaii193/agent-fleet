import { LandingError } from "./task-landing.ts";

export const PULL_REQUEST_BODY_LIMIT = 60_000;
export const CHECKS_SUMMARY = "Checks Agent Fleet ran itself (full output)";
export const DEVELOPER_SUMMARY = "What the developer ran";
export const CHECKS_LEFT_OUT = "The full output is too long for this description; read it in Agent Fleet.";
export const DEVELOPER_LEFT_OUT = "The list is too long for this description; read it in Agent Fleet.";

const COMMAND_LINE_PATTERN = /^ {2}- `/;

export interface PullRequestBodyParts {
  required: string;
  checks: string;
  developer: string;
  ending: string;
}

function detailsBlock(summary: string, content: string): string {
  return content ? `<details><summary>${summary}</summary>\n\n${content}\n\n</details>\n\n` : "";
}

export function commandsLeftOutLine(count: number): string {
  return `  - (${count} older command(s) left out to keep this description short; the full list is in Agent Fleet)`;
}

function withNewestCommands(content: string, excess: number): string | null {
  const lines = content.split("\n");
  const commandIndexes = lines.flatMap((line, index) => (COMMAND_LINE_PATTERN.test(line) ? [index] : []));
  const toFree = excess + commandsLeftOutLine(commandIndexes.length).length + 1;
  const leftOut = new Set<number>();
  let freed = 0;
  for (const index of commandIndexes) {
    if (freed >= toFree) break;
    leftOut.add(index);
    freed += (lines[index] ?? "").length + 1;
  }
  if (freed < toFree) return null;
  const note = commandsLeftOutLine(leftOut.size);
  return lines.flatMap((line, index) => (index === commandIndexes[0] ? [note] : leftOut.has(index) ? [] : [line])).join("\n");
}

export function fitPullRequestBody({ required, checks, developer, ending }: PullRequestBodyParts, limit: number = PULL_REQUEST_BODY_LIMIT): string {
  const render = (checksContent: string, developerContent: string): string => `${required}${detailsBlock(CHECKS_SUMMARY, checksContent)}${detailsBlock(DEVELOPER_SUMMARY, developerContent)}${ending}`;
  const requiredText = render("", "");
  if (requiredText.length > limit) throw new LandingError(`The pull request description needs ${requiredText.length} characters for the criteria, decisions and to-dos alone, and the limit is ${limit}`);

  const checksLeftOut = checks && CHECKS_LEFT_OUT;
  for (const checksContent of [checks, checksLeftOut]) {
    const whole = render(checksContent, developer);
    if (whole.length <= limit) return whole;
    const shortened = withNewestCommands(developer, whole.length - limit);
    if (shortened !== null) return render(checksContent, shortened);
  }
  const withNotesOnly = render(checksLeftOut, developer && DEVELOPER_LEFT_OUT);
  return withNotesOnly.length <= limit ? withNotesOnly : requiredText;
}
