const FENCE_PATTERN = /^\s*(?:```|~~~)/;
const SECTION_PATTERN = /^##\s+(.+)$/;
const FINDING_PATTERN = /^###\s+/;
const IMPORTANT_PATTERN = /^\**\s*(?:important|blocking|quan trọng)(?![\p{L}])/iu;
const SCENARIO_PATTERN = /failure scenario|tình huống (?:lỗi|hỏng)|kịch bản (?:lỗi|hỏng)/iu;
const LOCATION_PATTERN = /`[^`\s]+:\d+(?:[-:,]\d+)*`|[\w@./\\-]*\w\.[A-Za-z]\w*:\d+(?:[-:]\d+)*/g;
const SCENARIO_START_LENGTH = 400;
const LEFT_OUT = "[…]";

interface ReportLine {
  text: string;
  isFenced: boolean;
}

interface ReportSection {
  title: string | null;
  lines: ReportLine[];
}

function reportLinesOf(report: string): ReportLine[] {
  let isInFence = false;
  return report.split(/\r?\n/).map((text) => {
    const isFenceLine = FENCE_PATTERN.test(text);
    const isFenced = isInFence || isFenceLine;
    if (isFenceLine) isInFence = !isInFence;
    return { text, isFenced };
  });
}

function startsWith(pattern: RegExp, line: ReportLine): boolean {
  return !line.isFenced && pattern.test(line.text);
}

function sectionsOf(lines: readonly ReportLine[]): ReportSection[] {
  const sections: ReportSection[] = [{ title: null, lines: [] }];
  for (const line of lines) {
    if (startsWith(SECTION_PATTERN, line)) sections.push({ title: SECTION_PATTERN.exec(line.text)?.[1] ?? "", lines: [] });
    sections.at(-1)?.lines.push(line);
  }
  return sections;
}

function findingsOf(section: ReportSection): ReportLine[][] {
  const findings: ReportLine[][] = [];
  for (const line of section.lines) {
    if (startsWith(FINDING_PATTERN, line)) findings.push([]);
    findings.at(-1)?.push(line);
  }
  return findings;
}

function textOf(lines: readonly ReportLine[]): string {
  return lines.map((line) => line.text).join("\n");
}

function withoutFences(lines: readonly ReportLine[]): ReportLine[] {
  return lines.filter((line) => !line.isFenced);
}

function locationsIn(lines: readonly ReportLine[]): string[] {
  return [...new Set(lines.flatMap((line) => line.text.match(LOCATION_PATTERN) ?? []))];
}

function essentialsOf(finding: readonly ReportLine[]): string {
  const [title, ...body] = finding;
  const plain = withoutFences(body);
  const inText = locationsIn(plain);
  const locations = inText.length > 0 ? inText : locationsIn(body);
  const scenario = plain.find((line) => SCENARIO_PATTERN.test(line.text))?.text ?? "";
  const scenarioStart = scenario.length > SCENARIO_START_LENGTH ? `${scenario.slice(0, SCENARIO_START_LENGTH)}${LEFT_OUT}` : scenario;
  return [title?.text ?? "", locations.join(", "), scenarioStart].filter(Boolean).join("\n");
}

function withDetails(essentials: string, finding: readonly ReportLine[], room: number): string {
  const details = textOf(withoutFences(finding).slice(1)).trim();
  if (room <= LEFT_OUT.length) return essentials;
  const shown = details.length > room ? `${details.slice(0, room - LEFT_OUT.length)}${LEFT_OUT}` : details;
  return `${essentials}\n${shown}`;
}

function condenseFindings(heading: string, findings: readonly ReportLine[][], limit: number): string {
  const essentials = findings.map(essentialsOf);
  const used = heading.length + essentials.reduce((total, text) => total + text.length + 2, 0);
  const room = Math.floor((limit - used) / findings.length) - 1;
  const parts = findings.map((finding, index) => withDetails(essentials[index] ?? "", finding, room));
  return [heading, ...parts].join("\n\n");
}

function condenseFreeText(lines: readonly ReportLine[], limit: number): string {
  const located = lines.filter((line, index) => {
    const next = lines[index + 1];
    return locationsIn([line]).length > 0 || (next !== undefined && locationsIn([next]).length > 0);
  });
  const kept = textOf(located);
  const room = limit - kept.length - LEFT_OUT.length - 2;
  return room > 0 ? `${kept}\n${LEFT_OUT}\n${textOf(lines).slice(0, room)}` : kept;
}

export function condenseReviewReport(report: string, limit: number): string {
  if (report.length <= limit) return report;
  const lines = reportLinesOf(report);
  const withoutCode = textOf(withoutFences(lines));
  const important = sectionsOf(lines).filter((section) => section.title !== null && IMPORTANT_PATTERN.test(section.title));
  const findings = important.flatMap(findingsOf);
  const areLocationsInText = findings.every((finding) => locationsIn(withoutFences(finding)).length > 0);
  if (withoutCode.length <= limit && areLocationsInText) return withoutCode;
  if (findings.length === 0) return condenseFreeText(important.length > 0 ? important.flatMap((section) => section.lines) : lines, limit);
  return condenseFindings("## Important", findings, limit);
}
