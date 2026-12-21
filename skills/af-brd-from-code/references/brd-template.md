# Template BRD chuẩn

Mọi BRD dùng đúng cấu trúc này. Thứ tự mục cố định để dev và agent tìm thông tin ở cùng một chỗ. Mục chưa có thông tin thì giữ nguyên tiêu đề và ghi `_Chưa có thông tin_`, không tự bịa.

Đường dẫn: `<project-slug>/brd/<ID>-<ten-chuc-nang-khong-dau>.md`, ví dụ `mvp/brd/MVP-003-thanh-toan-vnpay.md`.

Tiền tố ID theo project: `MVP` (mvp), `GA` (gofind-assistant), `TS` (think-smart-forum). Project mới thì hỏi người dùng chọn tiền tố, không tự đặt. Số thứ tự tăng dần theo project, không dùng lại số đã bỏ.

````markdown
---
id: MVP-003
title: Thanh toán qua VNPay
project: mvp
status: draft            # draft | in-review | approved | implemented | deprecated
source: code             # code | interview | mixed
owner: ""
created: 2026-11-25
updated: 2026-11-25
scope:
  in: ["Tạo đơn thanh toán", "Nhận callback kết quả"]
  out: ["Hoàn tiền", "Thanh toán quốc tế"]
modules: ["payment", "order"]          # module/thư mục code liên quan
related: [MVP-001, MVP-004]            # BRD liên quan
code_refs: ["src/payment/vnpay.service.ts"]
issues: []
---

# MVP-003 · Thanh toán qua VNPay

> [!NOTE]
> Tóm tắt một hai câu: chức năng này làm gì và cho ai.

## 1. Mục tiêu và bối cảnh
## 2. Phạm vi
### 2.1 Trong phạm vi
### 2.2 Ngoài phạm vi
## 3. Đối tượng người dùng
| Vai trò | Mô tả | Quyền liên quan |
|---|---|---|
## 4. Yêu cầu chức năng
| Mã | Yêu cầu | Độ ưu tiên | Nguồn | Độ chắc chắn |
|---|---|---|---|---|
| FR-01 | Người dùng có thể ... | Must | `src/...` | ✅ Từ code |
## 5. Quy tắc nghiệp vụ
| Mã | Quy tắc | Nguồn | Độ chắc chắn |
|---|---|---|---|
| BR-01 | ... | | |
## 6. Luồng xử lý
### 6.1 Luồng chính
### 6.2 Luồng ngoại lệ
## 7. Dữ liệu và tích hợp
### 7.1 Dữ liệu liên quan
### 7.2 API / dịch vụ ngoài
## 8. Tiêu chí nghiệm thu
- [ ] AC-01: Given ... When ... Then ...
## 9. Câu hỏi còn mở
| # | Câu hỏi | Người trả lời | Trạng thái |
|---|---|---|---|
## 10. Lịch sử thay đổi
| Ngày | Thay đổi | Tác giả | Nguồn (commit/PR) |
|---|---|---|---|
````

## Nhãn độ chắc chắn

- `✅ Từ code`: đọc trực tiếp từ code, có `code_refs`.
- `🔎 Suy luận`: suy ra từ tên hàm, comment, commit, issue; cần người xác nhận.
- `❓ Cần xác nhận`: code không cho biết, chỉ ghi lại để hỏi.

Code cho biết hệ thống đang làm gì, không cho biết nó nên làm gì. Vì vậy mục đích kinh doanh, độ ưu tiên và quy tắc không thể hiện trong code luôn mang nhãn `🔎` hoặc `❓`.
