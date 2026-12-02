# Kiểm thử E2E bằng Playwright

```
npm run test:e2e          # chạy toàn bộ kịch bản, tự bật server ở cổng 3100
npm run test:e2e:report   # mở báo cáo HTML (video, trace, ảnh chụp)
```

Lần đầu trên máy mới cần tải trình duyệt: `npx playwright install chromium`.

## Cách chạy
- `playwright.config.js` tự khởi động `node server.js` ở **cổng 3100** (không đụng server cổng 3000 đang chạy), dùng
  database trong `.env`.
- Mail trỏ vào cổng đóng (`SMTP_HOST=127.0.0.1`, `SMTP_PORT=9`) nên **không gửi email thật**; log sẽ ghi
  `ECONNREFUSED`, đó là bình thường.
- `GEMINI_API_KEY` bị để trống: trợ lý mua sắm chạy chế độ dự phòng (không gọi AI), nên test không tốn quota.
- Mỗi test ghi **video**, **trace** và **ảnh chụp** vào `test-results/`; báo cáo HTML ở `playwright-report/`. Cả hai thư
  mục đều nằm trong `.gitignore`. Mở trace bằng `npx playwright show-trace <đường dẫn>/trace.zip`.

## Các kịch bản (21 test)
| File | Nội dung |
|---|---|
| `storefront.spec.js` | Trang chủ và `/healthz`, danh mục và tìm theo tên, trang sản phẩm (mô tả, bảng thông số, phiên bản), giỏ hàng tăng số lượng |
| `checkout.spec.js` | Chỉ còn COD và VNPay, khách đặt đơn COD qua 3 bước, voucher đúng và sai, chặn số điện thoại sai |
| `chatbot.spec.js` | Trả lời khi không có key AI, nhãn nguồn của lý do, câu hỏi nối tiếp gửi kèm sản phẩm cũ, nút làm mới, phím Escape |
| `security.spec.js` | API admin không trả dữ liệu cho khách, `/admin/app` chuyển về trang đăng nhập admin, POST thiếu CSRF bị từ chối, route MoMo đã bị gỡ |
| `mobile.spec.js` | Không tràn ngang ở 4 trang chính và trợ lý chiếm đủ màn hình trên điện thoại (thiết bị Pixel 7) |

## Lưu ý
- Test đặt hàng **tạo dữ liệu thật** trong database của `.env`: mỗi lần chạy thêm một đơn COD và một tài khoản khách
  `e2e-…@example.test`, và trừ 1 sản phẩm tồn kho.
- Test dùng sản phẩm id 301 (MacBook Air M3) và voucher `NEW10` của dữ liệu seed.
- `npm test` không chạy thư mục `e2e/` (đuôi `.spec.js`).
