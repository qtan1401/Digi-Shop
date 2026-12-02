# Digi-Shop

[![CI](https://github.com/qtan1401/Digi-Shop/actions/workflows/ci.yml/badge.svg)](https://github.com/qtan1401/Digi-Shop/actions/workflows/ci.yml)

Cửa hàng thương mại điện tử bán laptop, màn hình và phụ kiện máy tính, viết bằng Node.js. Đồ án cuối kỳ môn 502070.

**Bản đang chạy:** https://digishop-b6mg.onrender.com
(gói miễn phí của Render ngủ sau 15 phút không có truy cập, lần mở đầu có thể mất khoảng 50 giây)

## Tính năng

**Khách hàng**
- Mua hàng không cần đăng nhập: hệ thống tự tạo tài khoản theo email và gửi email xác nhận đơn.
- Đăng ký, đăng nhập bằng email hoặc Google, hồ sơ, đổi và quên mật khẩu, nhiều địa chỉ giao hàng (địa chỉ mặc định được điền sẵn khi thanh toán).
- Trang chủ (hàng mới, bán chạy, từng danh mục), danh mục có phân trang, tìm kiếm, lọc theo danh mục, hãng, khoảng giá, số sao, thẻ, sắp xếp theo tên và giá.
- Trang sản phẩm: thư viện ảnh, mô tả, bảng thông số kỹ thuật, nhiều phiên bản với giá và tồn kho riêng.
- Giỏ hàng cập nhật tức thì, thanh toán 3 bước, mã giảm giá 5 ký tự (tối đa 3 mã mỗi đơn), điểm thưởng 10% giá trị đơn (1 điểm = 1.000₫).
- Thanh toán khi nhận hàng (COD) hoặc VNPay QR (sandbox).
- Lịch sử đơn, chi tiết đơn, bảng lịch sử trạng thái.
- Bình luận (khách không cần đăng nhập) và đánh giá sao (cần đăng nhập), cập nhật realtime qua WebSocket.
- Trợ lý mua sắm AI trả lời bằng tiếng Việt, gợi ý sản phẩm dựa trên mô tả, thông số và phiên bản.

**Quản trị** (đường dẫn riêng `/admin`, tài khoản admin không dùng được trang bán hàng)
- Dashboard cơ bản và nâng cao (năm, quý, tháng, tuần, khoảng ngày; doanh thu, lợi nhuận, so sánh kỳ trước).
- Quản lý sản phẩm (nhiều phiên bản, ảnh), danh mục và thẻ, người dùng (khóa, mở khóa), đơn hàng (lọc theo thời gian, đổi trạng thái), voucher.

## Công nghệ

| Lớp | Công nghệ |
|---|---|
| Server | Node.js 24, Express 5 |
| Cơ sở dữ liệu | PostgreSQL 17 (Neon khi triển khai), Prisma 7 với `@prisma/adapter-pg` |
| Xác thực | JWT trong cookie, mật khẩu băm argon2, CSRF (kiểm tra origin và token), Google Identity Services |
| Realtime | WebSocket (`ws`), sự kiện đánh giá qua bảng PostgreSQL |
| Giao diện | HTML, CSS và JavaScript thuần |
| Thanh toán | VNPay (sandbox), COD |
| Email | Nodemailer, SMTP relay Brevo |
| Ảnh sản phẩm | Cloudinary (hoặc thư mục local khi phát triển) |
| Trợ lý AI | Google Gemini (REST, không thêm thư viện) |
| Kiểm thử | `node --test`, bộ test PostgreSQL thật, Playwright E2E |
| CI/CD | GitHub Actions, Render |
| Đóng gói | Docker |

## Kiến trúc và mở rộng ngang

Ứng dụng không giữ trạng thái trong bộ nhớ: dữ liệu, phiên đăng nhập, giới hạn truy cập và sự kiện đánh giá đều nằm trong PostgreSQL dùng chung, nên chạy được nhiều instance sau một load balancer.

```mermaid
flowchart LR
    Browser[Trình duyệt] --> LB[Load balancer :8080]
    LB --> I1[App :3101]
    LB --> I2[App :3102]
    LB --> I3[App :3103]
    I1 --> PG[(PostgreSQL dùng chung)]
    I2 --> PG
    I3 --> PG
```

Chạy thử cụm 3 instance trên máy (xem [docs/scaling.md](docs/scaling.md)):

```bash
npm run cluster            # 3 instance (cổng 3101–3103) và load balancer (cổng 8080)
npm run cluster:smoke      # 30 yêu cầu, thấy local-1, local-2, local-3
npm run cluster:ratelimit  # giới hạn đăng nhập dùng chung giữa các instance
```

Muốn mở web qua cổng 8080, thêm `http://localhost:8080` vào `APP_ORIGIN`. Bản Render miễn phí chỉ có một instance.

## Chạy trên máy

Cần Node.js 24 và PostgreSQL 17.

```bash
git clone https://github.com/qtan1401/Digi-Shop.git
cd Digi-Shop
npm install
cp .env.example .env     # điền DATABASE_URL, JWT_ACCESS_SECRET, ADMIN_DEFAULT_PASSWORD, ...
npm run db:setup         # tạo database, migrate, generate Prisma Client, nạp dữ liệu mẫu
npm start                # http://localhost:3000
```

Trên Windows PowerShell, thay `cp` bằng `Copy-Item .env.example .env`.

Tài khoản quản trị mặc định có tên đăng nhập `admin123`. Mật khẩu là giá trị `ADMIN_DEFAULT_PASSWORD` bạn đặt trong `.env` lúc nạp dữ liệu (nên dài từ 16 ký tự). Trang đăng nhập admin: `/admin`.

### Biến môi trường chính

Danh sách đầy đủ và ghi chú nằm trong [.env.example](.env.example). Không đưa file `.env` lên git.

| Biến | Dùng để |
|---|---|
| `DATABASE_URL` | Kết nối PostgreSQL |
| `JWT_ACCESS_SECRET` | Khóa ký phiên đăng nhập (ít nhất 32 byte ngẫu nhiên) |
| `APP_ORIGIN` | Địa chỉ web, dùng cho CSRF, WebSocket và địa chỉ quay về của thanh toán |
| `GOOGLE_CLIENT_ID` | Đăng nhập Google |
| `SMTP_*`, `MAIL_FROM` | Gửi email xác nhận, quên mật khẩu |
| `VNPAY_*`, `PAYMENT_ENV` | VNPay, đặt `PAYMENT_ENV=sandbox` để dùng cổng thử |
| `CLOUDINARY_URL`, `PRODUCT_IMAGE_STORAGE` | Lưu ảnh sản phẩm |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Trợ lý AI (để trống thì trợ lý trả sản phẩm theo bộ lọc, không gọi AI) |

## Lệnh npm

| Lệnh | Việc |
|---|---|
| `npm start` | Chạy một instance |
| `npm run db:setup` | Tạo database, migrate, generate, seed |
| `npm run db:migrate`, `db:seed` | Chỉ migrate hoặc chỉ nạp dữ liệu |
| `npm test` | Test đơn vị và tích hợp (dùng dữ liệu giả trong bộ nhớ) |
| `npm run test:db` | Test trên PostgreSQL thật (cần `TEST_DATABASE_URL` trỏ tới database có tên kết thúc `_test`) |
| `npm run test:e2e` | Test trình duyệt Playwright, tự bật server cổng 3100 ([docs/e2e.md](docs/e2e.md)) |
| `npm run cluster` | Cụm 3 instance |

## Kiểm thử

- `npm test`: hơn 450 test (thanh toán, voucher, điểm thưởng, đặt hàng khách, phân quyền, đánh giá realtime).
- `npm run test:db`: ràng buộc, đồng thời, dashboard, seed, tìm kiếm trên PostgreSQL thật.
- `npm run test:e2e`: 21 kịch bản trình duyệt chạy được trên máy (thêm 1 kịch bản VNPay chỉ chạy trên web đã triển khai), ghi video và trace. Đặt `E2E_BASE_URL` để chạy trên web đã triển khai (kịch bản đặt hàng cần thêm `E2E_ALLOW_WRITES=1`).

## CI/CD và triển khai

Mỗi lần đẩy lên `master`, [GitHub Actions](.github/workflows/ci.yml) chạy 3 job: test đơn vị, test PostgreSQL và build Docker. [render.yaml](render.yaml) đặt `autoDeployTrigger: checksPass`, nên Render chỉ tự triển khai khi cả ba job xanh. Cơ sở dữ liệu trên Neon, ảnh trên Cloudinary. Hướng dẫn từng bước: [docs/deploy.md](docs/deploy.md).

## Thanh toán

COD và VNPay QR (sandbox). Đơn VNPay chờ thanh toán 5 phút, hết hạn thì trả lại tồn kho. Chi tiết cấu hình và địa chỉ IPN: [docs/payments.md](docs/payments.md).

## Trợ lý mua sắm AI

`POST /api/chat`: server lọc sản phẩm theo danh mục, khoảng giá và tồn kho, rồi một lần gọi Gemini đọc mô tả, thông số và phiên bản để chọn tối đa 3 sản phẩm, mỗi lý do ghi rõ nguồn. Sản phẩm AI đưa ra ngoài danh sách đã lọc bị loại, thẻ sản phẩm lấy từ cơ sở dữ liệu. Không gửi thông tin khách lên Gemini. Giới hạn 8 câu mỗi phút cho mỗi IP.

## Cấu trúc thư mục

```
src/
  routes/ controllers/ services/ repositories/   luồng xử lý theo lớp
  middlewares/ auth/ db/ infra/ realtime/         xác thực, kết nối, WebSocket
public/                 giao diện (HTML, CSS, JS)
prisma/                 schema, migration, dữ liệu mẫu
scripts/cluster/        chạy nhiều instance, smoke test
test/ test-db/ e2e/     test tích hợp, test PostgreSQL, test trình duyệt
docs/                   tài liệu triển khai, mở rộng, thanh toán, E2E
```

Thuật ngữ nghiệp vụ dùng thống nhất trong mã nguồn và tài liệu nằm ở [GLOSSARY.md](GLOSSARY.md).
