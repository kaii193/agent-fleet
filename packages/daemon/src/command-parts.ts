// Splits a shell command into the commands it runs, as the shell would: quotes are respected, so a
// ";" inside `node -e "a(); b()"` does not split it, and "&", "&&", "|", ";" and new lines do.

export interface ParsedCommand {
  parts: string[];
  // Something that runs or writes more than its words show: $(…), `…`, <(…), or a redirect to or
  // from a file (sending output to another stream or to /dev/null is fine).
  isOpaque: boolean;
}

const HARMLESS_REDIRECT = /^(?:&?[0-9]?>{1,2}(?:&[0-9]|\s*(?:\/dev\/null|NUL)\b))/i;

export function parseCommand(command: string): ParsedCommand {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let isOpaque = false;
  const push = () => {
    parts.push(current.trim());
    current = "";
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index] ?? "";
    const next = command[index + 1] ?? "";
    if (quote === "'") {
      if (char === "'") quote = null;
      current += char;
      continue;
    }
    if (char === "\\") {
      current += char + next;
      index += 1;
      continue;
    }
    if (char === "`" || (char === "$" && next === "(")) isOpaque = true;
    if (quote === '"') {
      if (char === '"') quote = null;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    const redirect = HARMLESS_REDIRECT.exec(command.slice(index))?.[0];
    if (redirect && (char === ">" || char === "&" || /(?:^|\s)$/.test(current))) {
      current += redirect;
      index += redirect.length - 1;
      continue;
    }
    if (char === ">" || char === "<") isOpaque = true;
    if (char === "&" || char === "|" || char === ";" || char === "\n" || char === "\r") {
      push();
      if ((char === "&" || char === "|") && next === char) index += 1;
      continue;
    }
    current += char;
  }
  push();
  // An unclosed quote cannot be read for sure.
  return { parts: parts.filter(Boolean), isOpaque: isOpaque || quote !== null };
}

export function commandParts(command: string): string[] {
  return parseCommand(command).parts;
}
