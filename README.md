# Digi-Shop

[![CI](https://github.com/qtan1401/Digi-Shop/actions/workflows/ci.yml/badge.svg)](https://github.com/qtan1401/Digi-Shop/actions/workflows/ci.yml)

A full-stack e-commerce store for laptops, monitors and PC accessories, built with Node.js, Express and PostgreSQL. It covers the whole shopping flow (catalog, cart, checkout, payments, orders, loyalty points, reviews) plus a separate admin portal, and it runs as several stateless instances behind a load balancer.

**Live demo:** https://digishop-b6mg.onrender.com
The demo runs on Render's free tier, so the first request after a quiet period can take about 50 seconds while the service wakes up.

## Highlights

- **Guest checkout.** Buying needs no account: an account is created from the email, the order is saved to it, and a confirmation email is sent.
- **Money-safe checkout.** Vouchers, loyalty points, stock and payment amount are priced and locked inside one database transaction, so concurrent orders cannot oversell stock or redeem a voucher twice.
- **VNPay payments.** Signed payment URL, QR code, 5-minute expiry with stock release, and idempotent signed callbacks (a late or repeated notification never pays an order twice).
- **Realtime reviews.** Comments and star ratings appear in other open tabs without a reload, over WebSockets that keep working across instances.
- **Horizontally scalable.** Sessions, rate limits and review events live in PostgreSQL rather than process memory; the payment-expiry worker is guarded by an advisory lock. A local cluster of three instances behind a load balancer is included.
- **AI shopping assistant.** A Gemini-powered chat widget that narrows the catalog with rules, then reads product descriptions, specs and variants to recommend items. Each reason cites its source, picks outside the filtered list are discarded, and it falls back to plain filtered results if the AI is unavailable.
- **Separate admin portal.** Dashboards (year, quarter, month, week or custom range, with previous-period comparison), product, category, tag, user, order and voucher management. Admin accounts cannot use the storefront.
- **Tested and automated.** 450+ unit and integration tests, tests against a real PostgreSQL, Playwright end-to-end tests, and a GitHub Actions pipeline that gates deployment.

## Features

**Storefront**
- Home page with new arrivals, best sellers and per-category strips
- Catalog with pagination, keyword search, filters (category, brand, price range, rating, tags) and sorting
- Product pages with image gallery, spec table and variants that each have their own price and stock
- Cart that updates instantly, three-step checkout, up to three voucher codes per order
- COD and VNPay (sandbox) payments
- Order history, order details and a status timeline
- Loyalty points: earn 10% of the order total back, spend them on the next order
- Sign up with email or Google, profile, password change and recovery, multiple saved addresses
- Comments (guests allowed) and star ratings (signed-in users)

**Admin** (`/admin`)
- Overview and advanced statistics
- Products with variants and images (Cloudinary), categories and tags, inventory
- Users (view, edit, lock and unlock), orders (filter by time range, change status with enforced transitions), vouchers

## Tech stack

| Area | Technology |
|---|---|
| Server | Node.js 24, Express 5 |
| Database | PostgreSQL 17 (Neon in production), Prisma 7 with the `pg` driver adapter |
| Auth | JWT in cookies, argon2 password hashing, CSRF protection (origin check plus double-submit token), Google Identity Services |
| Realtime | WebSockets (`ws`), review events through a PostgreSQL table |
| Frontend | Server-served HTML, CSS and vanilla JavaScript |
| Payments | VNPay (sandbox), cash on delivery |
| Email | Nodemailer over an SMTP relay (Brevo) |
| Images | Cloudinary (local folder in development) |
| AI | Google Gemini over REST |
| Testing | `node --test`, PostgreSQL contract tests, Playwright |
| CI/CD | GitHub Actions, Docker, Render |

## Architecture

The app keeps no state in memory, so any number of instances can serve the same traffic.

```mermaid
flowchart LR
    Browser --> LB[Load balancer :8080]
    LB --> I1[App :3101]
    LB --> I2[App :3102]
    LB --> I3[App :3103]
    I1 --> PG[(PostgreSQL)]
    I2 --> PG
    I3 --> PG
```

| State | Where it lives |
|---|---|
| Catalog, carts, orders, sessions | PostgreSQL |
| Rate-limit counters | `rate_limit_buckets` table, shared by all instances |
| Review events for WebSocket clients | `review_events` table, polled by instances that hold sockets |
| Payment expiry worker | One instance at a time through `pg_try_advisory_xact_lock` |
| Uploaded product images | Cloudinary |

More detail and a failover walkthrough: [docs/scaling.md](docs/scaling.md).

## Getting started

Requirements: Node.js 24 and PostgreSQL 17.

```bash
git clone https://github.com/qtan1401/Digi-Shop.git
cd Digi-Shop
npm install
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
# edit .env: DATABASE_URL, JWT_ACCESS_SECRET, ADMIN_DEFAULT_PASSWORD, ...
npm run db:setup          # create database, run migrations, generate client, seed demo data
npm start                 # http://localhost:3000
```

The seed adds 42 products in 6 categories, vouchers, customers and about two years of demo orders. The admin portal is at `/admin` (username `admin123`; the password is the `ADMIN_DEFAULT_PASSWORD` you set in `.env`).

Run three instances behind a load balancer on your machine:

```bash
npm run cluster           # app on :3101-3103, load balancer on :8080
npm run cluster:smoke     # requests are spread across local-1, local-2 and local-3
```

To use port 8080 in the browser, add `http://localhost:8080` to `APP_ORIGIN`.

### Configuration

See [.env.example](.env.example) for every variable. The main ones:

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection |
| `JWT_ACCESS_SECRET` | Signing key for sessions (32+ random bytes) |
| `APP_ORIGIN` | Public origin, used for CSRF, WebSockets and payment return URLs |
| `GOOGLE_CLIENT_ID` | Google sign-in |
| `SMTP_*`, `MAIL_FROM` | Order, account and password-reset emails |
| `VNPAY_*`, `PAYMENT_ENV` | VNPay credentials; `PAYMENT_ENV=sandbox` uses the test gateway |
| `CLOUDINARY_URL`, `PRODUCT_IMAGE_STORAGE` | Product image storage |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | AI assistant (without a key it answers with filtered products only) |

## Testing

```bash
npm test             # unit and integration tests, in-memory fakes
npm run test:db      # contract tests against a real PostgreSQL (TEST_DATABASE_URL must end in _test)
npm run test:e2e     # Playwright, starts its own server on :3100 and records video and traces
```

The end-to-end suite can also target a deployed site with `E2E_BASE_URL`; specs that place orders additionally require `E2E_ALLOW_WRITES=1`. See [docs/e2e.md](docs/e2e.md).

## CI/CD and deployment

Every push to `master` runs [three GitHub Actions jobs](.github/workflows/ci.yml): unit and integration tests, PostgreSQL contract tests, and a Docker image build. [`render.yaml`](render.yaml) sets `autoDeployTrigger: checksPass`, so Render deploys a commit only after all three pass. Production uses Render (app), Neon (PostgreSQL) and Cloudinary (images). Step-by-step setup: [docs/deploy.md](docs/deploy.md).

## AI shopping assistant

`POST /api/chat` takes a question and the last few turns. The server filters products by category, budget and stock, then makes a single Gemini call that reads the remaining products' descriptions, specification tables and variants and returns up to three picks with cited reasons. The server drops any pick that is not among the filtered candidates, builds the product cards from the database, rate-limits each IP and sends no customer data to the model.

## Payments

Cash on delivery and VNPay QR (sandbox). A VNPay order waits five minutes for payment, then expires and returns its stock. Signed callbacks are verified and idempotent. Details and gateway setup: [docs/payments.md](docs/payments.md).

## Project layout

```
src/
  routes/ controllers/ services/ repositories/   request handling, by layer
  middlewares/ auth/ db/ infra/ realtime/         auth, database, rate limits, WebSockets
public/                 HTML, CSS and JavaScript for the storefront and admin
prisma/                 schema, migrations, seed data
scripts/cluster/        multi-instance runner and smoke tests
test/ test-db/ e2e/     integration, PostgreSQL and browser tests
docs/                   deployment, scaling, payments and E2E guides
```

Domain terms used across the code and docs are defined in [GLOSSARY.md](GLOSSARY.md).
