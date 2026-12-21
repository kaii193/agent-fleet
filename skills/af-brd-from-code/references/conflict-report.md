# Mẫu báo cáo conflict

Báo cáo này gửi lại cho người dùng trong cuộc trò chuyện. Không ghi nó vào cây BRD (`<project>/brd/`) và không merge phần conflict vào BRD nào. Nếu người dùng muốn lưu, lưu ngoài cây BRD (ví dụ file tạm trong thư mục làm việc), không commit vào repo BRD.

```markdown
## Báo cáo conflict: <project> · <phạm vi đã đọc>

Đã đọc: <số chức năng> chức năng từ code, so với <số> BRD hiện có.
Kết quả: <n> ghi được, <m> bị giữ lại do conflict.

### C-01 · <loại: Phạm vi | Nội dung> · <mức: Chặn | Cần xem>
- **Chức năng từ code:** <tên>, tại `<đường dẫn:dòng>`
- **BRD liên quan:** <ID> mục <số mục>
- **BRD đang nói:** "<trích ngắn>"
- **Code đang làm:** "<mô tả ngắn>"
- **Vì sao conflict:** <một câu>
- **Lựa chọn:**
  1. Giữ BRD, coi code là sai/lỗi thời → tạo issue sửa code
  2. Cập nhật BRD theo code
  3. Tách thành BRD mới (chức năng thực chất khác nhau)
- **Đề xuất của tôi:** <số lựa chọn> vì <lý do>

### Đã ghi (không conflict)
| Chức năng | Hành động | BRD |
|---|---|---|

### Đang giữ lại (chờ quyết định)
| Chức năng | Conflict | BRD bị ảnh hưởng |
|---|---|---|
```

## Cách đặt mức

- **Chặn**: ghi sẽ làm BRD tự mâu thuẫn hoặc đè lên quyết định nghiệp vụ đã duyệt (`status: approved/implemented`).
- **Cần xem**: lệch nhỏ, ví dụ khác tên gọi hoặc khác giá trị mặc định, vẫn chờ người dùng quyết nhưng ít rủi ro.

## Biến thể CI: comment trên PR code

Dùng trong chế độ review PR (CI). Một comment duy nhất cho mỗi PR, sửa lại mỗi lần chạy. Dòng đầu là marker để tìm lại comment và để workflow đọc kết luận.

```markdown
<!-- gf-brd-review result=<attention|pass|error> sha=<commit ngắn đã review> -->
## BRD review · <owner/repo>#<số PR>

**Kết quả: 📝 Cần lưu ý về BRD | ✅ Không ảnh hưởng BRD | ⚠️ Lỗi đầu vào** · so với `<repo BRD>@<nhánh>` (<số> BRD) · Chỉ nhắc, không chặn merge.

| Chức năng bị ảnh hưởng | Phân loại | BRD | Ghi chú |
|---|---|---|---|

### Lệch với BRD
<các mục C-01, C-02… theo mẫu ở trên, bỏ dòng mức. Lựa chọn đầu tiên luôn là "Cập nhật BRD theo code của PR này"; lựa chọn "Sửa code cho khớp BRD" chỉ khi thay đổi hành vi là ngoài ý muốn.>

### BRD cần cập nhật
| Chức năng | Phân loại (MỚI/BỔ SUNG) | BRD đích đề xuất |
|---|---|---|

### Việc cần làm
- Mở PR trên repo BRD cập nhật các BRD ở trên theo code, hoặc
- Nếu thay đổi hành vi là ngoài ý muốn, sửa code trong PR này.
```

Không có lệch thì bỏ trống mục "Lệch với BRD"; không có gì cần cập nhật thì bỏ luôn "Việc cần làm", giữ bảng. Dòng `BRD_REVIEW_RESULT=<…>` in ở cuối output của lượt chạy, khớp với `result` trong marker.
