# Quy chuẩn định dạng BRD

## 1. Cấu trúc file

Tên file: `<ID>-<ten-khong-dau>.md` trong `<project-slug>/brd/`. Cấu trúc chi tiết, front matter và nhãn độ chắc chắn nằm trong `brd-template.md` (cùng thư mục). Đó là nguồn chuẩn, tài liệu này chỉ bổ sung quy ước trình bày.

Thứ tự mục cố định:

1. Mục tiêu và bối cảnh
2. Phạm vi (trong / ngoài)
3. Đối tượng người dùng
4. Yêu cầu chức năng
5. Quy tắc nghiệp vụ
6. Luồng xử lý
7. Dữ liệu và tích hợp
8. Tiêu chí nghiệm thu
9. Câu hỏi còn mở
10. Lịch sử thay đổi
11. Ghi chú khác (chỉ khi có nội dung không xếp được)

## 2. Mã định danh

| Loại | Mã | Ví dụ |
|---|---|---|
| Yêu cầu chức năng | `FR-nn` | `FR-01` |
| Quy tắc nghiệp vụ | `BR-nn` | `BR-03` |
| Tiêu chí nghiệm thu | `AC-nn` | `AC-02` |

Mã duy nhất trong từng BRD, tăng dần, không dùng lại mã đã bỏ (đánh dấu `~~FR-04~~ (đã bỏ)`). Tham chiếu giữa BRD dùng dạng `MVP-003#FR-02`.

## 3. Trình bày

**Callout** (GitHub alerts), mỗi loại một mục đích:

```markdown
> [!NOTE]
> Tóm tắt đầu tài liệu, thông tin bổ sung.

> [!WARNING]
> Chỗ mơ hồ hoặc mâu thuẫn trong tài liệu gốc cần người quyết định.

> [!IMPORTANT]
> Ràng buộc bắt buộc dev phải tuân thủ.
```

**Bảng** cho dữ liệu có cột cố định (yêu cầu, quy tắc, actor, tích hợp). Tối đa khoảng 6 cột; quá thì tách bảng. Ô dài chuyển xuống phần văn xuôi và để mã tham chiếu trong bảng.

**Nghiệm thu** viết dạng `Given / When / Then`, mỗi điều một dòng, checkbox `- [ ]`.

**Mermaid** cho luồng, trạng thái, quan hệ dữ liệu:

- Luồng nhiều bước hoặc rẽ nhánh: `flowchart TD`
- Tương tác giữa người dùng, hệ thống, dịch vụ ngoài: `sequenceDiagram`
- Vòng đời đối tượng: `stateDiagram-v2`
- Quan hệ dữ liệu: `erDiagram`

Sơ đồ đặt ngay trên đoạn văn xuôi mô tả cùng luồng, tối đa khoảng 15 nút. Quá lớn thì tách theo luồng. Nhãn nút dùng tiếng Việt ngắn, đặt trong ngoặc kép nếu có dấu đặc biệt.

**Mục lục**: thêm sau callout tóm tắt khi tài liệu hơn khoảng 150 dòng, dạng danh sách link `[1. Mục tiêu](#1-mục-tiêu-và-bối-cảnh)`. Kiểm tra anchor khớp tiêu đề.

**Ngôn ngữ**: tiếng Việt; thuật ngữ kỹ thuật giữ nguyên tiếng Anh (API, webhook, token). Một khái niệm dùng một tên xuyên suốt, nếu gốc dùng hai tên cho cùng một thứ thì ghi vào "Câu hỏi còn mở" thay vì tự chọn.

## 4. INDEX.md của project

```markdown
# Danh mục BRD · <project>

Cập nhật: <ngày>. Tổng quan hệ thống: [OVERVIEW](OVERVIEW.md)

| ID | Chức năng | Trạng thái | Owner | Cập nhật |
|---|---|---|---|---|
| [MVP-001](brd/MVP-001-dang-nhap.md) | Đăng nhập bằng SĐT | approved | Kaii | 2026-11-25 |
```

Sắp xếp theo ID. Lấy dữ liệu từ front matter, không nhập tay khác với front matter. Số hàng phải bằng số file BRD trong thư mục.
