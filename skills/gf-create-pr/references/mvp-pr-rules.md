# Quy tắc PR của Go-Find-VN/mvp

Đọc từ `main` @ `857f932` (26/11/2026). Đây là bản ghi chú để định hướng. Khi chạy, luôn đọc lại các file nguồn bên dưới; chỗ nào khác thì file nguồn đúng.

## Kiểm tra trên PR: `.github/workflows/pr-validation.yml`

Chạy khi PR vào `main` hoặc `develop` được mở, sửa, có commit mới, mở lại. Một job `PR Validation (metadata)`, gồm 4 kiểm tra:

| # | Kiểm tra | Quy tắc | Hỏng thì |
|---|---|---|---|
| 1 | Tiêu đề PR | `^(\w+)(?:\(([^)]+)\))?(!)?: (.+)$`. Type thuộc `feat, fix, docs, style, refactor, perf, test, build, ci, chore, revert`. Scope (không bắt buộc, có thể nhiều scope cách nhau bằng dấu phẩy) thuộc `auth, property, search, map, payment, verification, tour, pms, ai-chat, notifications, leads, conversations, admin, devops, ci, db, infra, agents, web, frontend, security`. Mô tả không bắt đầu bằng chữ hoa. Tiêu đề bắt đầu bằng `WIP` thì bỏ qua kiểm tra này | Fail |
| 2 | Tên nhánh | `^(feat\|feature\|fix\|hotfix\|docs\|chore\|refactor\|test\|ci\|perf\|build\|revert)\/.+`. Quy ước trong `CLAUDE.md`: `feat/ISSUE-XX-mo-ta` | Fail |
| 3 | Mô tả PR | Bắt buộc khớp `(?:closes?\|fixes?\|resolves?\|refs?\|related to\|part of\|implements?\|addresses?)\s+#\d+`. `Closes #N` chỉ khi PR làm trọn issue. Nên có chữ `test`, `manual test`, `no test needed` hoặc `không cần test` (thiếu chỉ cảnh báo) | Fail nếu thiếu issue |
| 4 | File được bảo vệ | Sửa `docs/architecture/openapi.yaml`, `docs/architecture/ERD.md`, `docs/architecture/ADRs.md` hoặc `prisma/schema.prisma` thì trong PR phải có thay đổi ở một file tên chứa `CHANGE_REQUEST.md`. PR quá 3000 file cũng fail | Fail |

Lưu ý: scope của mvp khác quy tắc chung "một từ là tên module". Dùng đúng danh sách trên, ví dụ thay đổi PMS dùng `pms`, AI mode dùng `ai-chat`.

## CI chính: `.github/workflows/ci.yml`

- Không có trigger `pull_request`. Chỉ chạy khi push lên `main` và khi chạy tay (`workflow_dispatch`).
- Comment đầu file: PR được kiểm trước khi push bằng bước chạy lại local `gf-ci-replay`, chạy file này theo ngữ nghĩa `pull_request`. Các quyết định trong `CHANGE_REQUEST.md` cũng đặt điều kiện "green gf-ci-replay on the final head".
- Tại thời điểm ghi chú này, `gf-ci-replay` không có trong repo mvp, trong `.claude/skills` của mvp hay trong `gofind-method`. Không tìm được thì báo người dùng là chưa chạy được replay, không coi là đã qua.
- Các job chính: `Static Checks (lint, schema, contracts, config)`, `Unit Tests (API, web, scripts)`, `Build Check (Nx + spec typecheck)`, `Integration`, `UI Geometry (browser)`, `E2E (browser, shard n/3)`.

## Quy trình trong `CLAUDE.md` (mục 6)

- Nhánh mới cắt từ `origin/main`: `git checkout -b feat/ISSUE-XX-description origin/main`.
- Trước khi tạo PR: `git merge origin/main`, xử lý conflict, rồi `gh pr create` với liên kết issue.
- Cấm `git push origin main`, `git push --force`, `git reset --hard origin/main`.
- Agent mở được PR nhưng không merge. Chỉ Human Dev merge, sau khi CI xanh và có 1 approval (`.github/BRANCH_PROTECTION.md`).
- Sửa `openapi.yaml`, ERD hay schema thì phải dừng và tạo `CHANGE_REQUEST.md` trước, theo mục "Khi nào tạo CHANGE_REQUEST.md".
- Trước khi code hoặc review phải đọc `.claude/skills/gf-coding-standards/SKILL.md`.

## BRD

Project `mvp`, tiền tố `MVP`, BRD ở `gofind-brd/mvp/`. Nhánh nguồn của BRD là `main`.
