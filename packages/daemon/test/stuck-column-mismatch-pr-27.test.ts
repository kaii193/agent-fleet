import { expect, it } from "vitest";
import { expectStuckColumnNamed } from "./fixtures/stuck-column-name.ts";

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
const APP_WITHOUT_THE_COLUMN = `  {
    key: "waiting",
    title: "Waiting",
    emptyText: "Nothing is waiting",
  },`;
const readmeSaying = (place: string) => `Task mà agent đã hết lượt thử hoặc làm nhiều vòng không tiến thêm, và PR mà các task sửa không sửa nổi (CI, conflict, lỗi review), nằm ở ${place}. Cột này chỉ hiện khi có task, không tính vào số việc cần bạn và không báo.`;
const NAME_NOT_FOUND = /to contain 'cột riêng \*\*Agents stuck\*\*'/;
const LABEL_NOT_FOUND = 'The app source has no title for the board column "agents-stuck"';

it.each<[string, string, string, RegExp | string]>([
  ["a README that gives the column another name", APP_SAYING_AGENTS_STUCK, readmeSaying("cột riêng **Agent chưa sửa được**"), NAME_NOT_FOUND],
  ["a README that does not name the column", APP_SAYING_AGENTS_STUCK, readmeSaying("cột riêng"), NAME_NOT_FOUND],
  ["a README whose column name is not bold", APP_SAYING_AGENTS_STUCK, readmeSaying("cột riêng Agents stuck"), NAME_NOT_FOUND],
  ["an app source without the column's title", APP_WITHOUT_THE_COLUMN, readmeSaying("cột riêng **Agents stuck**"), LABEL_NOT_FOUND],
])("refuses %s", (_what, appSource, readme, error) => {
  expect(() => expectStuckColumnNamed(appSource, readme)).toThrow(error);
});
