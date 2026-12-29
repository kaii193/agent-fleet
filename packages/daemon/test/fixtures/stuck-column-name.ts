import { expect } from "vitest";

const STUCK_COLUMN_TITLE = /key: "agents-stuck",\r?\n\s*title: "([^"\n]+)"/;

function stuckColumnNameIn(appSource: string): string {
  const name = STUCK_COLUMN_TITLE.exec(appSource)?.[1];
  if (!name) throw new Error('The app source has no title for the board column "agents-stuck"');
  return name;
}

export function expectStuckColumnNamed(appSource: string, readme: string): void {
  expect(readme).toContain(`cột riêng **${stuckColumnNameIn(appSource)}**`);
}
