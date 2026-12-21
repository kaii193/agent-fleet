# Đồng bộ BRD theo PR code

## Đầu vào

| Mục | Lấy từ |
|---|---|
| Repo code, số PR, commit head | Bước 3 của SKILL.md |
| Project, tiền tố ID, nhánh nguồn | Bảng "Project" trong `README.md` của `Go-Find-VN/gofind-brd` |
| Diff | `gh pr diff <số> -R <owner/repo>` (không dùng diff local, để khớp đúng thứ người review thấy) |

## Bản clone gofind-brd

Dùng bản clone sẵn có cạnh repo code (`../gofind-brd`) nếu có và cây làm việc sạch; không sạch thì dừng và báo, không stash hay xóa thay đổi của người dùng. Không có bản clone thì `gh repo clone Go-Find-VN/gofind-brd` vào thư mục tạm.

Mỗi PR code có đúng một nhánh BRD `brd/<project>-pr<số PR>` cắt từ `main` của gofind-brd:

```bash
git -C <gofind-brd> fetch origin
git -C <gofind-brd> switch -c brd/<project>-pr<số> origin/main
# nhánh đã có (chạy lại): git switch brd/<project>-pr<số> && git merge origin/main
```

## Lọc trước, không cần LLM

```bash
git diff --numstat origin/<base>...HEAD | node <thư mục skill>/scripts/match-brds.mjs \
  --brd-dir <gofind-brd>/<project> \
  --title "<tiêu đề PR>" \
  --numstat -
```

Script in JSON:

| `decision` | Khi nào | Làm gì |
|---|---|---|
| `skip` | Type tiêu đề là `test`, `docs`, `chore`, `ci`, `build`, `style`, `refactor`, `perf`, `revert`; hoặc mọi file đổi đều là test, tài liệu, lockfile, `.github/`, `deploy/`, Docker, CSS, ảnh | Ghi `BRD: không ảnh hưởng nghiệp vụ (<reason>)`. Không đọc diff, không đọc BRD |
| `ask` | Hơn 30 file nghiệp vụ hoặc hơn 1.500 dòng | Báo `businessFiles`, `businessLines`, các BRD khớp; hỏi người dùng |
| `update` | Còn lại | Chuyển các trường dưới đây cho subagent |

- `brds`: BRD có `code_refs` chạm file trong PR, kèm danh sách file của từng BRD. Đây là các BRD duy nhất được đọc.
- `shared`: file mà hơn 3 BRD cùng trỏ tới (ví dụ `schema.prisma`, `env.schema.ts`). Chỉ đọc phần diff của file đó, rồi tự quyết BRD nào bị ảnh hưởng; không mở hết các BRD trỏ tới nó.
- `unmatched`: file nghiệp vụ chưa BRD nào nhận. Xem diff để quyết là bổ sung vào BRD trong `brds`, chức năng MỚI, hay không ảnh hưởng nghiệp vụ.

PR có type `refactor` hoặc `perf` mà thật ra đổi hành vi là lỗi của tiêu đề PR. Báo người dùng, không tự viết BRD.

## Cập nhật BRD

Chạy trong một subagent (`model: "sonnet"`). Brief cho subagent chỉ gồm: đường dẫn bản clone gofind-brd, project và tiền tố ID, JSON của script, diff của đúng các file trong `brds`, `shared`, `unmatched` (`gh pr diff <số> -R <owner/repo>` rồi lọc theo file), và các quy tắc của mục này. Subagent dùng `af-brd-from-code` ở chế độ thường, giới hạn phạm vi:

- Chỉ đọc các BRD trong `brds`. Đọc thêm `INDEX.md` khi có file `unmatched` cần xếp chức năng. Không đọc OVERVIEW, không đọc toàn bộ repo code.
- Không chạy kiểm tra chéo toàn bộ BRD; chỉ kiểm conflict giữa các BRD bị sửa trong lượt này.
- Một lượt, không chia nhiều subagent.
- Nhánh có file plan (`plan-issue-*.md` hoặc `overview-issue-*.md` trong `_gf-output/implementation-artifacts/`) với mục **BRD impact** thì đưa mục đó vào brief. Đó là danh sách quy tắc mà plan đã khai báo là giữ hoặc đổi, giúp subagent đi thẳng tới đúng `FR`/`BR`. Code thực tế vẫn là nguồn đúng: plan nói đổi mà code không đổi thì không sửa BRD.

Quy tắc riêng cho lượt chạy từ PR:

- **Code là nguồn đúng.** LỆCH giữa code của PR và BRD thì sửa BRD theo code, ghi giá trị cũ và mới ở mục 10. Không đề xuất sửa code cho khớp BRD, trừ khi người dùng nói thay đổi đó là ngoài ý muốn.
- **Lệch giữa hai hệ thống** (code của PR khác hành vi của repo khác, ví dụ mvp và gofind-assistant): mỗi BRD giữ hành vi code của repo mình, thêm dòng `⚠️ Lệch đã biết giữa hệ thống: … (xem <ID> <BR/FR>)` ở cả hai phía và một câu hỏi mở ở mục 9.
- **Conflict giữa các BRD** (hai BRD cùng nhận một chức năng, chạm `scope.out`): không tự phân xử. Không ghi phần đang conflict; báo người dùng theo mẫu `af-brd-from-code/references/conflict-report.md` và ghi phần còn lại.
- Thay đổi thuần kỹ thuật (refactor, test, giao diện không đổi hành vi, hạ tầng) không vào BRD.
- Dòng mục 10: `| <ngày> | Cập nhật theo <owner/repo>#<số PR> | af-create-pr | <repo>@<nhánh PR>:<commit ngắn> |`.
- Chạm danh sách chức năng thì cập nhật `INDEX.md` và cột độ phủ trong `OVERVIEW.md` của project.

Không có thay đổi nghiệp vụ nào thì không tạo nhánh, không commit gì, và trả về một lý do ngắn (ví dụ "chỉ sửa hiển thị, không đổi quy tắc") để phiên chính ghi dòng `BRD:` trên PR code.

## Kiểm tra trước khi commit

- Mọi BRD bị sửa còn đủ front matter, 10 mục đúng thứ tự, có Mermaid, `related` chỉ trỏ ID có thật.
- Mọi tham chiếu `<ID> FR/BR/AC-nn` mới thêm đều tồn tại trong BRD đích.
- Không có chuỗi giống bí mật (token, khóa).

## Commit và mở PR BRD

- Commit lên nhánh `brd/<project>-pr<số>`, một dòng tiêu đề: `docs(<project>): sync brds with <repo>#<số PR>`. Không có body, không có `Co-Authored-By`.
- `git push -u origin brd/<project>-pr<số>`. Không force-push.
- Mở PR vào `main` của gofind-brd, hoặc sửa PR đã có của nhánh đó (`gh pr list -R Go-Find-VN/gofind-brd --head brd/<project>-pr<số>`). Mỗi PR code chỉ có một PR BRD.
  - Tiêu đề: `docs(<project>): sync brds with <owner/repo>#<số PR>`.
  - Mô tả: `Theo code: <owner/repo>#<số PR> @ <commit ngắn>`; nhắc merge PR BRD **sau** khi PR code đã merge; bảng BRD đã sửa (ID, phân loại BỔ SUNG/LỆCH/MỚI, cũ → mới); lệch đã biết giữa hệ thống và conflict giữa BRD (nếu có).
- Không merge PR BRD.

## Hai đầu ra bắt buộc

Mỗi lượt có cập nhật BRD phải để lại đủ hai thứ, và báo cả hai ở bước 5:

1. **PR trên gofind-brd** chứa thay đổi BRD (mục trên).
2. **Thông báo trên PR code:**
   - dòng `BRD:` trong mô tả PR code trỏ tới PR BRD (`BRD: Go-Find-VN/gofind-brd#<số>`);
   - một comment trên PR code: `Cần xem lại BRD: Go-Find-VN/gofind-brd#<số>`, kèm bảng BRD đã sửa. Chạy lại thì sửa comment cũ (tìm comment chứa `Cần xem lại BRD:`), không đăng comment mới.

Lượt `skip` chỉ có dòng `BRD: không ảnh hưởng nghiệp vụ (<lý do>)`, không có PR BRD và không comment. Lượt `update` mà subagent kết luận không có thay đổi nghiệp vụ cũng vậy, với dòng `BRD: không ảnh hưởng nghiệp vụ (đã xem diff, <lý do>)`. Dòng này phải được ghi, vì bước 4.2 của SKILL.md dựa vào nó để không chạy lại subagent ở lần sau.

## Khi PR code có commit mới

Không tự chạy lại. BRD chỉ được cập nhật lại khi người dùng nói rõ ("cập nhật BRD cho PR này"); lúc đó chạy lại mục "Lọc trước" và "Cập nhật BRD" trên diff mới, thêm commit vào cùng nhánh `brd/<project>-pr<số>` (PR BRD tự cập nhật), sửa comment cũ trên PR code thay vì đăng comment mới. Nên làm một lần ngay trước khi merge. PR code bị đóng không merge thì đóng PR BRD tương ứng kèm lý do.
