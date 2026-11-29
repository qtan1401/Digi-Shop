const assert = require("node:assert/strict");
const { after, before, beforeEach, test } = require("node:test");
const { startAdminApp } = require("../test-support/admin-harness");

const state = { users: [], orders: [], orderItems: [], variants: [], products: [], refreshSessions: [], auditLogs: [], calls: [] };
const harness = startAdminApp(state);
const { hashPassword } = require("../src/services/auth.service");

const ADMIN = ["root", "admin"];
const USER = ["c1", "user"];

before(() => harness.start());
after(() => harness.stop());
beforeEach(async () => {
    const adminHash = await hashPassword("admin-pass-123");
    const userHash = await hashPassword("user-pass-123");
    state.users = [
        {
            id: "root",
            email: "admin@nodeshop.test",
            username: "admin",
            passwordHash: adminHash,
            role: "admin",
            status: "ACTIVE",
            authVersion: 1,
            forcePasswordChange: false,
            failedPasswordAttempts: 0,
            passwordLockedAt: null,
            createdAt: new Date("2025-01-01T00:00:00Z")
        },
        {
            id: "c1",
            email: "customer@nodeshop.test",
            username: "khach1",
            fullName: "Khách Hàng",
            passwordHash: userHash,
            role: "user",
            status: "ACTIVE",
            authVersion: 1,
            forcePasswordChange: false,
            failedPasswordAttempts: 0,
            passwordLockedAt: null,
            createdAt: new Date("2026-01-01T00:00:00Z")
        }
    ];
    state.orders = [];
    state.refreshSessions = [];
    state.auditLogs = [];
});

test("GET /admin serves dedicated admin login form when anonymous, redirects admin to /admin/app, and blocks customer", async () => {
    const anon = await harness.call("GET", "/admin", { redirect: "manual" });
    assert.equal(anon.status, 200);
    const html = await anon.text();
    assert.match(html, /id="admin-login-form"/);
    assert.doesNotMatch(html, /id="register-form"/);
    assert.doesNotMatch(html, /data-google-button/);

    const asAdmin = await harness.call("GET", "/admin", { as: ADMIN, redirect: "manual" });
    assert.equal(asAdmin.status, 302);
    assert.equal(asAdmin.headers.get("location"), "/admin/app");

    const asUser = await harness.call("GET", "/admin", { as: USER, redirect: "manual" });
    assert.equal(asUser.status, 302);
    assert.equal(asUser.headers.get("location"), "/403.html?context=admin");
});

test("GET /admin/app and /admin.html require admin session and have no storefront link", async () => {
    for (const path of ["/admin/app", "/admin.html"]) {
        const anon = await harness.call("GET", path, { redirect: "manual" });
        assert.equal(anon.status, 302, path);
        assert.equal(anon.headers.get("location"), "/admin");

        const asUser = await harness.call("GET", path, { as: USER, redirect: "manual" });
        assert.equal(asUser.status, 302, path);
        assert.equal(asUser.headers.get("location"), "/403.html?context=admin");
    }

    const legacy = await harness.call("GET", "/admin.html", { as: ADMIN, redirect: "manual" });
    assert.equal(legacy.status, 302);
    assert.equal(legacy.headers.get("location"), "/admin/app");

    const workspace = await harness.call("GET", "/admin/app", { as: ADMIN, redirect: "manual" });
    assert.equal(workspace.status, 200);
    const html = await workspace.text();
    assert.match(html, /id="admin-app"/);
    assert.match(html, /id="view-bao-mat"/);
    assert.doesNotMatch(html, /Xem cửa hàng/);
});

test("POST /api/auth/admin/login only accepts admins and POST /api/auth/login only accepts customers", async () => {
    const adminOk = await harness.json("POST", "/api/auth/admin/login", {
        body: { identifier: "admin", password: "admin-pass-123" }
    });
    assert.equal(adminOk.status, 200);
    assert.equal(adminOk.body.data.user.role, "admin");

    const userOnAdmin = await harness.json("POST", "/api/auth/admin/login", {
        body: { identifier: "customer@nodeshop.test", password: "user-pass-123" }
    });
    assert.equal(userOnAdmin.status, 401);
    assert.equal(userOnAdmin.body.error.code, "INVALID_CREDENTIALS");

    const adminOnCustomer = await harness.json("POST", "/api/auth/login", {
        body: { identifier: "admin", password: "admin-pass-123" }
    });
    assert.equal(adminOnCustomer.status, 401);
    assert.equal(adminOnCustomer.body.error.code, "INVALID_CREDENTIALS");

    const userOk = await harness.json("POST", "/api/auth/login", {
        body: { identifier: "customer@nodeshop.test", password: "user-pass-123" }
    });
    assert.equal(userOk.status, 200);
    assert.equal(userOk.body.data.user.role, "user");
});

test("authenticated admin is redirected away from all storefront HTML pages to /admin/app", async () => {
    const storefrontPages = [
        "/",
        "/index.html",
        "/catalog.html",
        "/danh-muc/laptop",
        "/hang/apple",
        "/the/gaming",
        "/product_info.html?id=1",
        "/cart.html",
        "/checkouts.html",
        "/orders.html",
        "/profile.html",
        "/auth.html"
    ];
    for (const path of storefrontPages) {
        const response = await harness.call("GET", path, { as: ADMIN, redirect: "manual" });
        assert.equal(response.status, 302, `Expected 302 for admin on ${path}`);
        assert.equal(response.headers.get("location"), "/admin/app", `Expected /admin/app redirect for ${path}`);
    }
});

test("authenticated admin is blocked (403) from storefront & shopping APIs while keeping admin APIs working", async () => {
    const blockedApis = [
        ["GET", "/api/products"],
        ["GET", "/api/products/info/1"],
        ["GET", "/api/landing/highlights"],
        ["GET", "/api/catalog/taxonomy"],
        ["POST", "/api/cart/validate"],
        ["POST", "/api/guest/checkout"],
        ["POST", "/api/guest/vouchers/quote"],
        ["POST", "/api/checkout/check-stock/1"]
    ];
    for (const [method, path] of blockedApis) {
        const res = await harness.json(method, path, { as: ADMIN, body: method === "POST" ? {} : undefined });
        assert.equal(res.status, 403, `Expected 403 for admin on ${method} ${path}`);
        assert.equal(res.body.error.code, "ADMIN_STOREFRONT_BLOCKED");
    }

    const features = await harness.json("GET", "/api/admin/features", { as: ADMIN });
    assert.equal(features.status, 200);

    const session = await harness.json("GET", "/api/auth/session", { as: ADMIN });
    assert.equal(session.status, 200);
    assert.equal(session.body.data.user.role, "admin");
});
