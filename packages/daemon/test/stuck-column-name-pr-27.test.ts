import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { expectStuckColumnNamed } from "./fixtures/stuck-column-name.ts";

const textOf = (file: string) => readFile(new URL(`../../../${file}`, import.meta.url), "utf8");

const APP_SAYING_AGENTS_STUCK = `  {
    key: "agents-stuck",
    title: "Agents stuck",
    emptyText: "No task is stuck",
    isHiddenWhenEmpty: true,
    info: {
      meaning: "Những task và pull request mà agent đã thử hết lượt nhưng chưa sửa được lỗi kỹ thuật.",
      action: "Bạn không phải quyết gì. Muốn agent làm tiếp thì mở task, ghi thêm hướng dẫn hoặc bấm Resume.",
    },
    groups: [{ key: "agents-stuck", title: "Agents stuck", info: "Agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, phần đã làm vẫn được giữ.", order: "recent" }],
  },`;
const README_SAYING_AGENTS_STUCK = "Task mà agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, và PR mà các task sửa không sửa nổi (CI, conflict, lỗi review), nằm ở cột riêng **Agents stuck**. Cột này chỉ hiện khi có task, không tính vào số việc cần bạn và không báo.";

const APP_SAYING_CHUA_SUA_DUOC = `  {
    key: "agents-stuck",
    title: "Agent chưa sửa được",
    emptyText: "No task is stuck",
    isHiddenWhenEmpty: true,
    info: {
      meaning: "Những task và pull request mà agent đã thử hết lượt nhưng chưa sửa được lỗi kỹ thuật.",
      action: "Bạn không phải quyết gì. Muốn agent làm tiếp thì mở task, ghi thêm hướng dẫn hoặc bấm Resume.",
    },
    groups: [{ key: "agents-stuck", title: "Agent chưa sửa được", info: "Agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, phần đã làm vẫn được giữ.", order: "recent" }],
  },`;
const README_SAYING_CHUA_SUA_DUOC = "Task mà agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, và PR mà các task sửa không sửa nổi (CI, conflict, lỗi review), nằm ở cột riêng **Agent chưa sửa được**. Cột này chỉ hiện khi có task, không tính vào số việc cần bạn và không báo.";

it("accepts the real README.md with the real app source", async () => {
  const [appSource, readme] = await Promise.all([textOf("packages/app/src/renderer/src/board-groups.ts"), textOf("README.md")]);
  expect(() => expectStuckColumnNamed(appSource, readme)).not.toThrow();
});

it.each([
  ["Agents stuck", APP_SAYING_AGENTS_STUCK, README_SAYING_AGENTS_STUCK],
  ["Agent chưa sửa được", APP_SAYING_CHUA_SUA_DUOC, README_SAYING_CHUA_SUA_DUOC],
])("accepts an app and a README that both say %s", (_name, appSource, readme) => {
  expect(() => expectStuckColumnNamed(appSource, readme)).not.toThrow();
});
