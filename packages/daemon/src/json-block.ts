function closingBraceOf(text: string, start: number): number {
  let depth = 0;
  let isInString = false;
  let isEscaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (isInString) {
      if (isEscaped) isEscaped = false;
      else if (character === "\\") isEscaped = true;
      else if (character === '"') isInString = false;
      continue;
    }
    if (character === '"') isInString = true;
    else if (character === "{") depth += 1;
    else if (character === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

// A model's reply may hold prose and several brace blocks around the JSON it was asked for, so
// this returns every top-level object that parses, in order, and never throws on malformed text.
export function jsonObjectsIn(text: string): unknown[] {
  const found: unknown[] = [];
  for (let start = text.indexOf("{"); start !== -1; ) {
    const end = closingBraceOf(text, start);
    const parsed = end === -1 ? undefined : tryParse(text.slice(start, end + 1));
    if (parsed !== undefined && parsed !== null && typeof parsed === "object") {
      found.push(parsed);
      start = text.indexOf("{", end + 1);
      continue;
    }
    start = text.indexOf("{", start + 1);
  }
  return found;
}

export function lastMatchingIn<T>(text: string, schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }): T | null {
  for (const candidate of jsonObjectsIn(text).reverse()) {
    const parsed = schema.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
  return null;
}
