# Phân loại và kiểm tra conflict

Thứ tự bắt buộc: **phân loại hết trước, kiểm tra conflict sau**. Phân loại chỉ cần biết chức năng đã có BRD hay chưa, nên rẻ và định hướng cho bước sau. Kiểm tra conflict tốn công đọc BRD, nên chỉ làm cho những chức năng đã trúng một BRD có sẵn hoặc chồng lấn phạm vi.

## Bước A. Phân loại

Với mỗi chức năng tìm được trong code, lập một dòng trong bảng kiểm kê:

| # | Chức năng | Module/code | Actor | Phân loại | BRD khớp |
|---|---|---|---|---|---|

Cách khớp: đọc `INDEX.md` của project, rồi front matter (`title`, `scope`, `modules`, `code_refs`) của các BRD có vẻ liên quan. Chỉ mở toàn bộ file khi front matter chưa đủ để quyết định. Khớp theo thứ tự ưu tiên: `code_refs` trùng, `modules` trùng, rồi tên/ý nghĩa nghiệp vụ.

Các loại:

| Loại | Điều kiện | Hướng xử lý |
|---|---|---|
| **MỚI** | Không BRD nào có `scope.in` hoặc `modules` hoặc `code_refs` chạm tới chức năng này | Tạo BRD mới (qua bước conflict) |
| **BỔ SUNG** | Thuộc đúng phạm vi một BRD sẵn có nhưng BRD chưa mô tả khía cạnh này (luồng, quy tắc, trường dữ liệu mới) | Thêm vào BRD đó, ghi vào lịch sử thay đổi |
| **TRÙNG** | BRD đã mô tả đúng như code | Không ghi gì, chỉ bổ sung `code_refs` nếu thiếu |
| **LỆCH** | BRD đã mô tả nhưng khác code | Chuyển sang bước conflict |
| **CHỒNG LẤN** | Chức năng nằm giữa hai BRD, hoặc nằm trong `scope.out` của BRD khớp | Chuyển sang bước conflict |

Mặc định chọn BỔ SUNG thay vì MỚI khi còn phân vân giữa hai loại: một chức năng nghiệp vụ nên có đúng một BRD, tách ra nhiều BRD làm tài liệu trôi.

## Bước B. Kiểm tra conflict

Chỉ chạy cho các dòng BỔ SUNG, LỆCH, CHỒNG LẤN, và cho dòng MỚI nếu tên/ý nghĩa gần giống BRD có sẵn.

**Conflict phạm vi**
- Chức năng mới thuộc `scope.out` của một BRD.
- Hai BRD cùng nhận một chức năng trong `scope.in`.
- Chức năng đi qua ranh giới module, khiến BRD đang `approved` phải đổi phạm vi.
- Phần BỔ SUNG làm BRD phình sang chức năng khác (dấu hiệu: cần thêm actor hoặc luồng chính mới hoàn toàn).

**Conflict nội dung**
- Cùng một quy tắc nhưng khác giá trị (hạn mức, thời gian hết hạn, số lần thử).
- Khác luồng hoặc thứ tự bước.
- Khác trạng thái hoặc vòng đời của một đối tượng.
- Khác vai trò được phép thực hiện.
- Hai yêu cầu không thể cùng đúng.

Khi nghi ngờ thì coi là conflict. Báo thừa chỉ tốn vài giây của người dùng, ghi nhầm vào BRD đã duyệt thì khó phát hiện.

## Bước C. Quyết định

- Không conflict → ghi (tạo mới hoặc bổ sung).
- Có conflict → **không ghi phần đó vào BRD nào**. Đưa vào báo cáo theo `conflict-report.md`, chờ người dùng.
- Một BRD có phần ghi được và phần conflict: ghi phần sạch, giữ phần conflict, nói rõ trong báo cáo.
- Người dùng đã quyết định xong một conflict thì làm theo lựa chọn đó ở lượt sau, ghi lý do vào lịch sử thay đổi.

## Bước D. Kiểm tra chéo giữa các BRD mới trong cùng lượt

Bước A chỉ so với BRD đã có trên repo. Khi một lượt tạo nhiều BRD (nhiều chức năng, hoặc nhiều người/agent viết song song), các BRD mới có thể nhận trùng nhau mà không bước nào thấy. Chạy bước này sau khi viết xong, trước khi mở PR.

- **Trùng phạm vi:** một mục trong `scope.in` của BRD này có cùng nghĩa với một mục trong `scope.in` của BRD khác. Đây là conflict phạm vi.
- **Lỗ hổng phạm vi:** một mục nằm trong `scope.out` của BRD này, trỏ sang BRD khác, nhưng BRD đó không nhận. Không phải conflict, nhưng ghi vào báo cáo.
- **`code_refs` dùng chung:** được phép, vì một file có thể phục vụ nhiều chức năng. Mở cả hai BRD xem có cùng mô tả một quy tắc hay luồng không. Cùng mô tả và cùng nội dung là trùng lặp: đề xuất BRD giữ quy tắc đó và BRD còn lại chỉ tham chiếu ID. Cùng mô tả nhưng khác nội dung là conflict nội dung.
- **Khác giá trị:** cùng quy tắc nhưng khác giá trị, trạng thái, vai trò hoặc thứ tự bước giữa hai BRD mới. Đây là conflict nội dung.

Báo các conflict này theo `conflict-report.md` như conflict với BRD cũ. Không tự chọn BRD nào đúng và không tự xóa đoạn trùng.
