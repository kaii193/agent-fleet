---
name: af-brd-format
description: Chuẩn hóa và làm đẹp tài liệu BRD dạng Markdown mà không đổi nội dung nghiệp vụ, gồm front matter, thứ tự mục cố định, bảng yêu cầu có mã FR/BR/AC, callout, sơ đồ Mermaid cho luồng, mục lục, lịch sử thay đổi, và bảng INDEX. Dùng khi người dùng nói "format lại BRD", "làm đẹp BRD", "chuẩn hóa BRD", "BRD này lộn xộn", "sắp xếp lại tài liệu cho dev đọc", "thêm sơ đồ vào BRD", "cập nhật INDEX BRD", hoặc đưa file BRD/tài liệu yêu cầu thô cần đưa về cấu trúc chuẩn. Không dùng để đọc code hoặc thêm chức năng mới (đó là af-brd-from-code, gf-brd-overview).
---

# af-brd-format: đưa BRD về một cấu trúc dễ đọc, không đổi ý nghĩa

Mục đích: dev, BA và agent mở bất kỳ BRD nào cũng biết tìm phạm vi, quy tắc, luồng và tiêu chí nghiệm thu ở đúng một chỗ. Skill này chỉ làm đẹp và sắp xếp. Nó không thêm yêu cầu, không đổi giá trị, không "sửa cho đúng" nội dung. Lý do: người duyệt BRD tin rằng diff do format chỉ là hình thức, nếu format lén đổi nghĩa thì mọi lần format sau đều không còn đáng tin.

Đọc `references/format-spec.md` trước khi làm (cấu trúc chuẩn, quy ước mã, callout, Mermaid, bảng INDEX).

## Quy trình

### 1. Nhận đầu vào

Một file, nhiều file, hoặc cả thư mục `<project>/brd/` trong repo BRD (đọc qua GitHub MCP hoặc cục bộ). Không rõ file nào thì hỏi. Làm trên bản sao: không ghi đè trước khi người dùng thấy kết quả.

### 2. Đọc và lập bản đồ nội dung

Với mỗi BRD, xác định từng đoạn thuộc mục chuẩn nào (mục tiêu, phạm vi, actor, yêu cầu, quy tắc, luồng, dữ liệu, nghiệm thu, câu hỏi mở, lịch sử). Đoạn không khớp mục nào giữ lại trong mục "Ghi chú khác" ở cuối, không xóa.

### 3. Sắp xếp và định dạng

Áp dụng `references/format-spec.md`:

- Front matter đủ trường; trường thiếu để `""` hoặc `[]`, không tự điền giá trị nghiệp vụ (owner, status).
- Mục theo thứ tự cố định. Mục chưa có thông tin giữ tiêu đề và ghi `_Chưa có thông tin_`.
- Yêu cầu, quy tắc, nghiệm thu thành bảng/danh sách có mã (`FR-01`, `BR-01`, `AC-01`). Mã đã tồn tại thì giữ nguyên để tham chiếu cũ không gãy; chỉ gán mã mới cho mục chưa có mã, đánh tiếp sau mã lớn nhất.
- Luồng được mô tả bằng văn xuôi từng bước thì thêm sơ đồ Mermaid tương ứng, giữ văn xuôi gốc bên dưới. Sơ đồ chỉ vẽ lại điều văn bản đã nói.
- Callout GitHub (`> [!NOTE]`, `> [!WARNING]`) cho tóm tắt, cảnh báo, điểm cần xác nhận.
- Mục lục khi tài liệu dài (hơn khoảng 150 dòng). Link nội bộ không gãy.
- Dòng ngắn, một ý một dòng trong danh sách, bảng căn gọn. Dùng tiếng Việt thống nhất một thuật ngữ cho một khái niệm.

### 4. Kiểm tra không đổi nghĩa

So bản mới với bản gốc trước khi giao. Mỗi con số, tên trường, điều kiện, vai trò, trạng thái trong gốc phải còn nguyên trong bản mới. Nếu thấy mâu thuẫn hoặc chỗ mơ hồ trong gốc, không sửa: thêm dòng vào "Câu hỏi còn mở" kèm callout `> [!WARNING]` tại chỗ đó. Liệt kê cho người dùng những gì đã dời mục, đã gán mã, đã thêm sơ đồ.

### 5. Cập nhật INDEX và ghi

Cập nhật `INDEX.md` của project (bảng ID, tên, trạng thái, owner, ngày cập nhật) theo front matter. Ghi vào nhánh riêng và mở Pull Request để người dùng xem diff; format hàng loạt nhiều file thì tách commit theo file. Không có quyền ghi thì xuất file vào thư mục làm việc và nói rõ chưa ghi lên repo.

### 6. Báo cáo

Ngắn: số file đã chuẩn hóa, mã mới gán, sơ đồ mới thêm, các chỗ mơ hồ đã đưa vào "Câu hỏi còn mở", và link PR.

## Nguyên tắc cần giữ

- Không đổi nội dung nghiệp vụ, không đổi trạng thái (`status`) và không đánh dấu `approved` thay người duyệt.
- Không xóa gì. Phần không xếp được vào mục chuẩn thì giữ trong "Ghi chú khác".
- Không bịa thông tin để lấp mục trống.
- Chạy lại trên file đã chuẩn hóa không được tạo thay đổi (idempotent): không thêm lại sơ đồ, không gán lại mã.
