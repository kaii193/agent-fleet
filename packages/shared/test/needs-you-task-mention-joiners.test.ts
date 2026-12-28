import { describe, expect, it } from "vitest";
import { groupSetupTodos } from "../src/needs-you-card.ts";

const TASK = "0877daed-9635-45a5-bfa8-3d8318f9cfc4";
const OTHER_TASK = "5b1f0c2e-7d34-4c8a-9e61-2f0a7b9d4e13";

describe("groupSetupTodos ignores a mention of two tasks however their ids are joined", () => {
  const work = "Mở cổng 8443";
  it.each([
    `${work} (task ${TASK}, và ${OTHER_TASK})`,
    `${work} (task ${TASK}, and ${OTHER_TASK})`,
    `${work} (task ${TASK}; ${OTHER_TASK})`,
    `${work} (task ${TASK}/${OTHER_TASK})`,
    `${work} (các task ${TASK} + ${OTHER_TASK})`,
  ])("%s", (mentioned) => {
    expect(groupSetupTodos([work, mentioned])).toEqual([[0, 1]]);
    expect(groupSetupTodos([mentioned, work])).toEqual([[0, 1]]);
  });
});
