---
name: af-create-pr
description: Tạo Pull Request trên một repo code GoFind (mvp, gofind-assistant, mvp-support-page…) đúng các kiểm tra CI của repo đó (tên nhánh, tiêu đề Conventional Commits với type/scope của repo, liên kết issue, file được bảo vệ cần CHANGE_REQUEST, chạy CI local trước khi push), rồi cập nhật BRD tương ứng trong repo gofind-brd theo code của PR qua một PR BRD riêng và báo trên PR code để xem lại BRD. Liên kết issue chỉ bắt buộc ở repo có CI kiểm. Dùng mỗi khi người dùng nói "tạo PR", "mở PR", "đẩy PR", "gh pr create", "lên PR cho nhánh này", "PR kèm BRD", hoặc code đã xong và cần đưa lên review, kể cả khi không nhắc tới BRD. Không dùng để review PR của người khác.
---

# Tạo PR đúng CI và cập nhật BRD

Một lượt chạy làm hai việc theo thứ tự: mở PR code qua được kiểm tra CI của repo, rồi cập nhật BRD trong `Go-Find-VN/gofind-brd` để BRD ghi đúng hành vi của code trong PR. Phần BRD là phần quan trọng nhất; PR code chỉ cần qua được đúng các kiểm tra mà repo đó thật sự có. BRD luôn đi theo code: khi code và BRD khác nhau thì BRD được cập nhật, không sửa code cho khớp BRD.

Khi PR đổi nghiệp vụ, một lượt chạy để lại **hai đầu ra**: một **PR trên gofind-brd** chứa thay đổi BRD, và một **thông báo trên PR code** ("Cần xem lại BRD: gofind-brd#N"). PR không đổi nghiệp vụ chỉ có dòng `BRD: không ảnh hưởng nghiệp vụ`.

Người dùng gọi skill này là đã đồng ý push nhánh code, mở PR code, push nhánh BRD và mở PR BRD. Skill không merge PR nào, không push thẳng nhánh chính của repo nào, không force-push.

## Bước 1. Xác định repo và quy tắc

1. Lấy repo (`gh repo view --json nameWithOwner,defaultBranchRef`), nhánh hiện tại và nhánh base. Base lấy theo cột "Repo code" trong `README.md` của gofind-brd (mvp dùng `main`; gofind-assistant và mvp-support-page dùng `dev`). Repo chưa có trong bảng thì dùng nhánh mặc định và báo ở bước 4 rằng repo chưa có BRD.
2. Đọc quy tắc PR **từ chính repo**, không dùng trí nhớ: các file `.github/workflows/*.yml` có trigger `pull_request` (với mvp là `pr-validation.yml`), `CLAUDE.md`, `.github/BRANCH_PROTECTION.md`, template PR nếu có. Rút ra: mẫu tên nhánh, danh sách type và scope cho tiêu đề, mẫu bắt buộc trong mô tả, danh sách file được bảo vệ và điều kiện kèm theo.
3. Quy tắc của repo thắng quy tắc chung (`af-start-code-commit`) khi hai bên khác nhau, ví dụ mvp cho phép mã issue trong tên nhánh (`feat/ISSUE-15-auth-otp`) và chỉ nhận scope trong danh sách của nó.

Chi tiết đã đọc cho mvp nằm ở `references/mvp-pr-rules.md`. Đọc lại file workflow của repo mỗi lần chạy; file đó đổi thì file workflow đúng, ghi chú trong references là cũ.

## Bước 2. Kiểm tra trước khi push

Làm đủ, theo thứ tự. Một bước không đạt thì dừng, báo người dùng đúng bước và lý do, không mở PR.

1. Cây làm việc sạch. Nhánh hiện tại không phải nhánh chính và khớp mẫu tên nhánh. Sai mẫu thì đề xuất tên mới, không tự đổi tên nhánh đã push.
2. `git fetch origin` rồi `git merge origin/<base>`. Có conflict thì dừng và báo danh sách file; không tự giải conflict nghiệp vụ.
3. Diff so với `origin/<base>` có chạm file được bảo vệ thì PR phải sửa kèm file yêu cầu (mvp: `CHANGE_REQUEST.md`). Thiếu thì dừng.
4. Chạy kiểm tra local mà repo yêu cầu trước khi push (mvp: CI không chạy trên PR, mà chạy lại `ci.yml` ở máy bằng `gf-ci-replay`). Không tìm thấy công cụ đó thì chạy các lệnh kiểm tra có sẵn trong repo (lint, typecheck, test của phần bị chạm), ghi rõ đã chạy gì, và báo rằng bước replay chưa làm. Không bao giờ ghi là đã qua CI khi chưa chạy.
5. Soạn tiêu đề và mô tả rồi tự kiểm bằng đúng regex trong workflow của repo:
   - Tiêu đề: `<type>(<scope>): <mô tả chữ thường>`, type và scope nằm trong danh sách của repo.
   - Liên kết issue chỉ bắt buộc khi CI của repo kiểm (mvp có kiểm). Repo không kiểm thì không có issue vẫn mở PR bình thường. Có issue thì dùng `Closes #N` khi PR làm trọn issue, `Refs #N` hoặc `Part of #N` khi làm một phần. Repo bắt buộc mà không biết số issue thì hỏi người dùng, không bịa.
   - Có mục test: lệnh đã chạy và kết quả, hoặc lý do không cần test.
   - Có dòng `BRD:` để bước 4 điền.
   - Không có dòng `Co-Authored-By` hay chữ ký AI.

## Bước 3. Push và mở PR code

1. `git push -u origin <nhánh>`.
2. `gh pr create --base <base> --title … --body-file …`. Nhánh đã có PR mở thì sửa PR đó (`gh pr edit`), không mở PR mới.
3. Ghi lại số PR và commit head ngắn.
4. Chỉ mở một PR cho mỗi nhánh. Chạy lại skill trên nhánh đã có PR thì sửa PR đó, không tạo PR mới, không đăng thêm comment trùng.

## Bước 4. Cập nhật BRD theo code của PR

Bước này tốn token nhất, nên chỉ chạy khi PR thật sự đổi nghiệp vụ và chỉ đọc đúng phần cần đọc. Làm theo `references/brd-sync.md`. Tóm tắt:

1. Tìm project trong bảng của gofind-brd theo repo code. Không có thì ghi `BRD: repo chưa có BRD` vào mô tả PR code và dừng bước này.
2. **Chỉ một lần cho mỗi PR.** Mô tả PR code đã có dòng `BRD:` được điền (link PR BRD hoặc "không ảnh hưởng nghiệp vụ") thì bỏ qua bước 4, trừ khi người dùng nói rõ "cập nhật BRD cho PR này". Commit mới trên PR không tự kích hoạt lại.
3. **Lọc không cần LLM:** chạy `scripts/match-brds.mjs` (cách gọi trong `references/brd-sync.md`). Kết quả:
   - `skip`: ghi `BRD: không ảnh hưởng nghiệp vụ (<lý do>)`, xong. Không đọc diff, không đọc BRD.
   - `ask`: PR lớn. Báo số file, số dòng, các BRD khớp, rồi hỏi người dùng có viết BRD lúc này không. Không thì ghi `BRD: chưa cập nhật (PR lớn, chờ chạy riêng)`.
   - `update`: sang bước 4.
4. **Giao cho subagent model rẻ** (Agent tool, `model: "sonnet"`), không viết BRD trong phiên chính. Brief chỉ gồm: các BRD khớp, danh sách file `shared` và `unmatched`, diff của đúng các file đó (`gh pr diff` lọc theo file), quy tắc trong `references/brd-sync.md`. Subagent không đọc OVERVIEW hay BRD khác, trừ khi một file `unmatched` cần xếp vào chức năng nào.
5. Subagent ghi BRD theo code trên nhánh `brd/<project>-pr<số PR>` của gofind-brd, push, mở PR BRD vào `main` (hoặc sửa PR đã có của nhánh đó), rồi trả lại link PR BRD và bảng BRD đã sửa. Không có thay đổi nghiệp vụ thì subagent không tạo nhánh, không mở PR, chỉ trả lý do; phiên chính ghi `BRD: không ảnh hưởng nghiệp vụ (đã xem diff, <lý do>)` vào mô tả PR code, không comment, và bỏ qua 6–7.
6. **Đầu ra 1, PR BRD:** kiểm tra PR BRD tồn tại (`gh pr view <số> -R Go-Find-VN/gofind-brd`) và có bảng BRD đã sửa trong mô tả.
7. **Đầu ra 2, thông báo trên PR code:** điền dòng `BRD: Go-Find-VN/gofind-brd#<số>` trong mô tả PR code, và đăng (hoặc sửa) comment `Cần xem lại BRD: Go-Find-VN/gofind-brd#<số>` kèm bảng BRD đã sửa.

Claude Code Review trên repo code đang ở chế độ thủ công. Skill không tự gọi review; muốn review thì comment `@claude review` trên PR.

## Bước 5. Báo lại

Báo ngắn, luôn có hai dòng đầu:

- **PR code:** link.
- **BRD:** link PR BRD trên gofind-brd kèm danh sách BRD đã sửa, hoặc lý do bỏ qua (`skip`, đã xem diff nhưng không đổi nghiệp vụ, `ask` chưa làm, repo chưa có BRD).

Sau đó: kết quả từng bước kiểm tra ở bước 2 kèm lệnh đã chạy, các conflict BRD cần người quyết, việc còn lại (CI replay chưa chạy, issue chưa rõ…). Nhắc thứ tự merge: PR code trước, PR BRD sau.
