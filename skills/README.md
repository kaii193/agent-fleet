# Agent Fleet skills

Đây là bản gốc của mọi skill mà agent của Agent Fleet dùng. Tên skill nào cũng bắt đầu bằng `af-`. Muốn thiết lập một sản phẩm mới thì bắt đầu với `af-setup`.

## Mặc định

App cài sẵn các skill này vào `~/.claude/skills` mỗi khi khởi động. Danh sách nằm ở `DEFAULT_SKILL_NAMES` trong `packages/daemon/src/skill-installer.ts`.

| Skill | Ai dùng | Để làm gì |
|---|---|---|
| `af-setup` | Người thiết lập Agent Fleet cho một sản phẩm (một phiên Claude) | Đăng ký workspace và repository, ghi lại cách sản phẩm chạy, điền `team.json`, chứng minh bằng preflight và một task thử |
| `af-brainstorm` | Người có yêu cầu còn thô (một phiên Claude) | So sánh vài cách làm, chốt quyết định và ví dụ về kết quả mong đợi, rồi chuyển sang `af-fleet-task` |
| `af-fleet-task` | Người giao task (một phiên Claude có MCP `agent-fleet`) | Viết yêu cầu thành task đúng chuẩn, mỗi tiêu chí có cách chứng minh |
| `af-write-requirement` | Supervisor | Biến yêu cầu thành mục tiêu và cách kiểm "đã đạt" |
| `af-planning` | Planner | Lập plan ngắn, có đường dẫn file thật |
| `af-review-adversarial-general` | Planner | Đọc lại plan với con mắt hoài nghi |
| `af-start-coding` | Developer | Quy tắc viết code khi không có ai trả lời: đúng phạm vi, ranh giới cần duyệt, lỗi, bảo mật, test |
| `af-debugging` | Developer | Tìm nguyên nhân gốc trước khi sửa lỗi |
| `af-review-diff` | Reviewer, Deep reviewer | Tìm lỗi thật trong thay đổi và kiểm lại từng phát hiện |
| `af-review-edge-case-hunter` | Deep reviewer | Đi hết các nhánh và trường hợp biên |
| `af-review-verification-gap` | Deep reviewer | Tìm hành vi đã đổi mà chưa có gì kiểm |

## Tuỳ chọn

Các skill này có trong bộ cài nhưng app không tự cài. `node scripts/install.mjs` cài chúng; skill nào đã có trong `~/.claude/skills` thì app cũng giữ cho nó luôn mới.

| Skill | Để làm gì |
|---|---|
| `af-brd-format` | Trình bày lại một tài liệu yêu cầu nghiệp vụ có sẵn |
| `af-brd-from-code` | Đọc code rồi viết hoặc cập nhật tài liệu yêu cầu nghiệp vụ |
| `af-frontend-patterns` | Quy ước viết giao diện theo component |
| `af-build-base-component` | Làm component gốc cho một design system |
| `af-create-pr` | Tạo pull request theo quy tắc CI của repository. Daemon không đọc skill này (xem bên dưới) |
| `af-start-code-commit` | Quy tắc nhánh, commit và pull request. Daemon không đọc skill này (xem bên dưới) |
| `af-editorial-review-prose` | Soát câu chữ của một văn bản |

## Nguồn tham khảo

- `af-debugging`: ý tưởng (tìm nguyên nhân gốc trước khi sửa, mỗi lần một giả thuyết, xem lại thiết kế sau nhiều lần sửa hỏng) tham khảo từ skill `systematic-debugging` của [obra/superpowers](https://github.com/obra/superpowers) (giấy phép MIT). Nội dung được viết lại bằng lời riêng.

## App cập nhật skill thế nào

Mỗi lần khởi động, daemon so từng skill trong bộ cài với bản trong `~/.claude/skills`. `scripts/install.mjs` dùng đúng quy tắc này.

| Bản trong `~/.claude/skills` | Việc app làm |
|---|---|
| Chưa có | Cài, nếu là skill mặc định (`install.mjs` cài cả skill tuỳ chọn) |
| Cũ hơn bản trong app, do app hoặc `install.mjs` cài và chưa ai sửa | Thay bằng bản trong app |
| Mới hơn bản trong app (do app hoặc `install.mjs` bản mới hơn cài) và chưa ai sửa | Giữ nguyên cả nội dung lẫn file đánh dấu; app không báo là đã cập nhật |
| Bạn đã sửa | Giữ nguyên; app báo khi có bản mới. Muốn lấy bản mới thì xoá thư mục của skill đó. Sau đó, với skill mặc định thì bấm **Khởi động lại daemon** trong tab Agents; với [skill tuỳ chọn](#tuỳ-chọn) thì chạy `node scripts/install.mjs` trong thư mục repo này, vì khởi động lại daemon không cài lại nó |
| Không rõ nguồn gốc: không có file đánh dấu đọc được và không khớp phiên bản nào của Agent Fleet | Giữ nguyên; app báo là không biết skill có bị sửa hay không. Muốn lấy bản mới thì xoá thư mục của skill đó. Sau đó, với skill mặc định thì bấm **Khởi động lại daemon** trong tab Agents; với [skill tuỳ chọn](#tuỳ-chọn) thì chạy `node scripts/install.mjs` trong thư mục repo này, vì khởi động lại daemon không cài lại nó |
| Là liên kết tới thư mục khác, hoặc là một file | Giữ nguyên, như skill không rõ nguồn gốc |
| Không phải skill của Agent Fleet | Không đụng tới |

App nhận ra skill của mình nhờ file `.agent-fleet.json` trong thư mục skill, ghi mã băm của nội dung đã cài (`hash`) và số thứ tự phiên bản của nó (`revision`): vị trí trong danh sách của skill đó ở `EARLIER_RELEASE_HASHES`, càng lớn càng mới. App dùng số này, không dùng số phiên bản của app, để biết bản nào mới hơn. Bản do `install.mjs` đời trước chép chưa có file này thì được so với mã băm của mọi phiên bản trước đây trong lịch sử repository (`EARLIER_RELEASE_HASHES`; `node scripts/e2e/skill-history-check.ts` kiểm bảng này có đủ và đúng thứ tự không). Không ghi được vào thư mục thì daemon vẫn chạy và app hiện lý do.

Ai sửa một skill trong `skills/` thì thêm mã băm mới vào **cuối** danh sách của skill đó trong `EARLIER_RELEASE_HASHES`, không sửa hay xoá dòng cũ. Quên thì `pnpm test` báo lỗi kèm mã cần thêm.

Daemon có `AGENT_FLEET_DATA_DIR` riêng mà không đặt `AGENT_FLEET_SKILLS_DIR` thì không cài gì, để các script kiểm thử không ghi vào thư mục skill thật.

## Pull request: phần nào là skill, phần nào là code

- **Mở pull request** là việc của daemon, không phải của skill: `packages/daemon/src/task-landing.ts` chạy `gh pr create` với tiêu đề và nội dung nó tự dựng. Muốn việc này theo quy tắc trong `af-create-pr` và `af-start-code-commit` thì đưa quy tắc đó vào `task-landing.ts`.
- **Review pull request** (PR Reviewer Worker) chạy agent `reviewer` với `af-review-diff`, nhưng phần lớn quy tắc nằm trong prompt ở `packages/daemon/src/pr-reviewer.ts`, kể cả điều gì được phép chặn. Muốn đổi cách chấm pull request thì sửa ở đó, không chỉ trong skill.

## Quy tắc mà các skill viết task giữ

- Task nào cũng có loại; loại quyết định những dòng "Done when" bắt buộc và kiểu bằng chứng.
- Tiêu chí nào cũng có bằng chứng: ảnh chụp, request và response, output của script hoặc một lệnh. Một agent kiểm chứng không biết gì về lượt chạy của developer tái hiện lại từng tiêu chí. Chỉ bắt buộc có lệnh nghiệm thu khi kết quả đến từ model hoặc một service thật.
- Bằng chứng của hành vi mới phải trượt trên code hôm nay vì đúng lý do; bằng chứng "không được hỏng" phải đạt trên code hôm nay.
- Không goal nào đòi một trạng thái mà developer không tới được từ worktree của mình (nhánh khác, production, service không chạy), và không goal nào được kiểm bằng cách đọc diff.
