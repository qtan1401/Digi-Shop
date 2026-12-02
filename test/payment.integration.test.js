const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { after, before, beforeEach, test } = require("node:test");

process.env.APP_ORIGIN = "https://payments.example.test";
process.env.PAYMENT_ENV = "production"; // do not inherit PAYMENT_ENV from a developer's .env
process.env.JWT_ACCESS_SECRET = "integration-test-secret-that-is-more-than-thirty-two-bytes";
process.env.VNPAY_TMN_CODE = "ABCD1234";
process.env.VNPAY_HASH_SECRET = "vnpay-test-secret";
process.env.VNPAY_PAY_URL = "https://pay.vnpay.vn/vpcpay.html";
process.env.VNPAY_IPN_URL = "https://payments.example.test/api/payments/vnpay/ipn";

// Order confirmation emails go through the real mailer; only the SMTP transport underneath nodemailer is faked.
process.env.SMTP_HOST = "smtp.example.test";
process.env.SMTP_PORT = "587";
process.env.SMTP_SECURE = "false";
process.env.SMTP_USER = "mailer";
process.env.SMTP_PASSWORD = "mailer-password";
process.env.MAIL_FROM = "Digi-Shop <shop@example.test>";
const nodemailer = require("nodemailer");
let sentMail;
let smtpDown;
nodemailer.createTransport = () => ({
    sendMail: async (message) => {
        if (smtpDown) throw new Error("SMTP connection refused");
        sentMail.push(message);
    }
});

const { userPointsMethods, lockUserRows } = require("../test-support/loyalty-fake");

let state;
let transactionTail = Promise.resolve();

const clone = (value) => value === undefined ? undefined : structuredClone(value);
const matches = (row, where = {}) => Object.entries(where).every(([key, expected]) => {
    const actual = row[key];
    if (expected === null) return actual === null || actual === undefined;
    if (expected && typeof expected === "object" && !(expected instanceof Date)) {
        if (Object.hasOwn(expected, "not") && (expected.not === null ? actual == null : actual === expected.not)) return false;
        if (Object.hasOwn(expected, "lte") && new Date(actual) > new Date(expected.lte)) return false;
        if (Object.hasOwn(expected, "gt") && new Date(actual) <= new Date(expected.gt)) return false;
        return true;
    }
    return actual === expected;
});

const withRelations = (row, args, current) => {
    if (!row) return undefined;
    const result = clone(row);
    if (args?.include?.items) {
        result.items = current.orderItems.filter((item) => item.orderId === row.id).map(clone);
    }
    if (args?.include?.statusHistory) {
        assert.deepEqual(args.include.statusHistory.orderBy, [{ createdAt: "desc" }, { id: "desc" }]);
        result.statusHistory = current.orderStatusHistory
            .filter((entry) => entry.orderId === row.id)
            .sort((a, b) => b.createdAt - a.createdAt || b.id - a.id)
            .map(clone);
    }
    if (args?.include?.order && row.orderId) {
        const order = current.orders.get(row.orderId);
        result.order = order ? clone(order) : null;
    }
    return result;
};

const makeClient = () => {
    const client = {
        $queryRaw: async (strings, key) => {
            const query = strings.join("");
            if (query.includes("FROM product_variants AS variant")) {
                const variant = state.productVariants.get(key);
                if (!variant) return [];
                const product = state.products.get(variant.productId);
                return product ? [{
                    ...clone(variant),
                    ...clone(product),
                    id: variant.id,
                    productId: variant.productId,
                    sku: variant.sku,
                    price: variant.price,
                    stock: variant.stock,
                    isActive: variant.isActive
                }] : [];
            }
            if (query.includes("FROM users")) return lockUserRows(state, key);
            return state.orders.has(key) ? [{ id: key }] : [];
        },
        user: {
            findUnique: async ({ where }) => clone(state.users.get(where.id) || null),
            ...userPointsMethods(() => state)
        },
        order: {
            create: async ({ data }) => {
                const { items: nestedItems, statusHistory: nestedHistory, ...fields } = clone(data);
                assert.deepEqual(Object.keys(nestedHistory), ["create"]);
                for (const entry of nestedHistory.create) {
                    state.orderStatusHistory.push({ id: state.orderStatusHistory.length + 1, orderId: data.id, createdAt: new Date(), ...entry });
                }
                const createdItems = nestedItems.create.map((item, index) => ({
                    id: index + 1,
                    orderId: data.id,
                    ...item
                }));
                const row = { ...fields, items: createdItems };
                state.orders.set(row.id, row);
                state.orderItems.push(...createdItems);
                return clone(row);
            },
            findUnique: async (args) => withRelations(state.orders.get(args.where.id), args, state),
            updateMany: async ({ where, data }) => {
                const row = state.orders.get(where.id);
                if (!row || !matches(row, where)) return { count: 0 };
                Object.assign(row, clone(data));
                return { count: 1 };
            }
        },
        orderStatusHistory: {
            create: async ({ data }) => {
                assert.deepEqual(Object.keys(data).sort(), ["orderId", "status"]);
                assert.ok(state.orders.has(data.orderId), "history row needs an existing order");
                state.orderStatusHistory.push({ id: state.orderStatusHistory.length + 1, createdAt: new Date(), ...clone(data) });
                return clone(state.orderStatusHistory.at(-1));
            }
        },
        orderItem: {
            findMany: async ({ where = {} }) => state.orderItems.filter((row) => matches(row, where)).map(clone)
        },
        orderVoucher: {
            findMany: async () => []
        },
        productVariant: {
            findUnique: async ({ where }) => clone(state.productVariants.get(where.id) || null),
            update: async ({ where, data }) => {
                const row = state.productVariants.get(where.id);
                if (!row) throw new Error("variant not found");
                if (data.stock?.increment !== undefined) row.stock += data.stock.increment;
                if (data.stock?.decrement !== undefined) row.stock -= data.stock.decrement;
                return clone(row);
            },
            updateMany: async ({ where, data }) => {
                const row = state.productVariants.get(where.id);
                const product = row && state.products.get(row.productId);
                if (!row || !product || (where.isActive !== undefined && row.isActive !== where.isActive) ||
                    (where.product?.isDeleted !== undefined && product.isDeleted !== where.product.isDeleted) ||
                    (where.stock?.gte !== undefined && row.stock < where.stock.gte)) return { count: 0 };
                if (data.stock?.decrement !== undefined) row.stock -= data.stock.decrement;
                if (data.stock?.increment !== undefined) row.stock += data.stock.increment;
                return { count: 1 };
            }
        },
        paymentAttempt: {
            findUnique: async (args) => withRelations(state.paymentAttempts.get(args.where.id), args, state),
            findFirst: async (args) => {
                const row = [...state.paymentAttempts.values()].find((item) => matches(item, args.where));
                return withRelations(row, args, state);
            },
            findMany: async (args = {}) => {
                let rows = [...state.paymentAttempts.values()].filter((row) => matches(row, args.where));
                if (args.orderBy?.createdAt === "asc") rows.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
                if (args.orderBy?.createdAt === "desc") rows.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
                if (args.orderBy?.expiresAt === "asc") rows.sort((a, b) => new Date(a.expiresAt) - new Date(b.expiresAt));
                if (args.orderBy?.completedAt === "desc") rows.sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));
                if (args.take !== undefined) rows = rows.slice(0, args.take);
                return rows.map((row) => withRelations(row, args, state));
            },
            create: async ({ data }) => {
                const now = new Date();
                const row = { createdAt: now, updatedAt: now, ...clone(data) };
                state.paymentAttempts.set(row.id, row);
                return clone(row);
            },
            update: async ({ where, data }) => {
                const row = state.paymentAttempts.get(where.id);
                if (!row) throw new Error("payment attempt not found");
                Object.assign(row, clone(data), { updatedAt: new Date() });
                return clone(row);
            },
            updateMany: async ({ where, data }) => {
                const row = state.paymentAttempts.get(where.id);
                if (!row || !matches(row, where)) return { count: 0 };
                Object.assign(row, clone(data), { updatedAt: new Date() });
                return { count: 1 };
            }
        },
        $transaction: async (work) => {
            const previousTransaction = transactionTail;
            let release;
            transactionTail = new Promise((resolve) => { release = resolve; });
            await previousTransaction;
            const previousState = state;
            state = clone(state);
            try {
                return await work(makeClient());
            } catch (error) {
                state = previousState;
                throw error;
            } finally {
                release();
            }
        }
    };
    return client;
};

const db = require("../src/db/prisma");
const fakePrisma = makeClient();
db.getPrismaClient = () => fakePrisma;
const app = require("../src/app");

const makeState = ({ attemptId = "a".repeat(32), expiresAt = new Date(Date.now() - 1000), stock = 0 } = {}) => {
    const createdAt = new Date(Date.now() - 10_000);
    const order = {
        id: "ORD-TEST-01",
        userId: "user-test-01",
        subtotal: 100_000,
        shippingFee: 0,
        discount: 0,
        totalPrice: 100_000,
        customerName: "Test Buyer",
        customerPhone: "0901234567",
        customerAddress: "Test address",
        customerNote: null,
        paymentMethod: "VNPAY",
        orderStatus: "PENDING",
        paymentStatus: "UNPAID",
        createdAt,
        updatedAt: createdAt
    };
    const attempt = {
        id: attemptId,
        orderId: order.id,
        provider: "VNPAY",
        amount: 100_000,
        status: "PENDING",
        providerTransactionId: null,
        qrPayload: null,
        paymentUrl: null,
        expiresAt,
        inventoryReleasedAt: null,
        completedAt: null,
        createdAt,
        updatedAt: createdAt
    };
    return {
        orders: new Map([[order.id, order]]),
        orderItems: [{
            orderId: order.id,
            variantId: 1,
            quantity: 1,
            nameSnapshot: "Test item",
            imageSnapshot: "",
            skuSnapshot: "TEST-SKU",
            optionsSnapshot: "[]",
            unitPrice: 100_000,
            lineTotal: 100_000
        }],
        products: new Map([[1, { id: 1, name: "Test item", image: "", isDeleted: false }]]),
        productVariants: new Map([[1, {
            id: 1,
            productId: 1,
            sku: "TEST-SKU",
            price: 100_000,
            stock,
            isActive: true,
            combinationKey: "[]",
            optionValues: []
        }]]),
        paymentAttempts: new Map([[attempt.id, attempt]]),
        orderStatusHistory: [{ id: 1, orderId: order.id, status: "PENDING", createdAt }],
        users: new Map([
            ["user-test-01", { id: "user-test-01", email: "buyer@example.test", status: "ACTIVE", role: "user", authVersion: 1, forcePasswordChange: false }],
            ["admin-test-01", { id: "admin-test-01", status: "ACTIVE", role: "admin", authVersion: 1, forcePasswordChange: false }]
        ])
    };
};

const tokenFor = (id, role = "user") => jwt.sign(
    { type: "access", ver: 1, role },
    process.env.JWT_ACCESS_SECRET,
    { subject: id, expiresIn: "10m" }
);

const headersFor = (id = "user-test-01", role = "user", csrf = false) => {
    const csrfValue = "csrf-token-for-payment-tests";
    const headers = {
        Cookie: `__Host-access_token=${tokenFor(id, role)}${csrf ? `; __Host-csrf_token=${csrfValue}` : ""}`
    };
    if (csrf) {
        headers.Origin = process.env.APP_ORIGIN;
        headers["x-csrf-token"] = csrfValue;
    }
    return headers;
};

const formEncode = (value) => encodeURIComponent(String(value))
    .replace(/[!'()*~]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");

const signVnPay = (params) => {
    const canonical = Object.keys(params).filter((key) => key.startsWith("vnp_") && key !== "vnp_SecureHash")
        .sort().map((key) => `${formEncode(key)}=${formEncode(params[key])}`).join("&");
    return crypto.createHmac("sha512", process.env.VNPAY_HASH_SECRET).update(canonical).digest("hex");
};

const vnpayFields = (attemptId) => ({
    vnp_Amount: "10000000",
    vnp_BankCode: "VNPAYQR",
    vnp_CardType: "QR",
    vnp_OrderInfo: "Payment attempt",
    vnp_ResponseCode: "00",
    vnp_TmnCode: process.env.VNPAY_TMN_CODE,
    vnp_TxnRef: attemptId,
    vnp_TransactionNo: "987654321",
    vnp_TransactionStatus: "00"
});

let server;
let baseUrl;
before(async () => {
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});
beforeEach(() => {
    state = makeState();
    transactionTail = Promise.resolve();
    sentMail = [];
    smtpDown = false;
});

test("VNPay signed success after expiry releases stock once and stays in reconciliation", async () => {
    const attemptId = "a".repeat(32);
    state.paymentAttempts.get(attemptId).provider = "VNPAY";
    const fields = vnpayFields(attemptId);
    fields.vnp_SecureHash = signVnPay(fields);
    const query = new URLSearchParams(fields);

    const callback = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${query}`);
    assert.equal(callback.status, 200);
    assert.equal((await callback.json()).RspCode, "00");
    assert.equal(state.paymentAttempts.get(attemptId).status, "LATE_SUCCESS");
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "UNPAID");
    assert.equal(state.productVariants.get(1).stock, 1);

    const duplicate = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${query}`);
    assert.equal((await duplicate.json()).RspCode, "00");
    assert.equal(state.productVariants.get(1).stock, 1);

    // Reconciliation is an admin extra: hidden (404) unless ADMIN_EXTRAS is on.
    const reconciliationRequest = () => fetch(`${baseUrl}/api/payments/reconciliation`, {
        headers: headersFor("admin-test-01", "admin")
    });
    assert.equal((await reconciliationRequest()).status, 404);
    process.env.ADMIN_EXTRAS = "1";
    let reconciliation;
    try {
        reconciliation = await reconciliationRequest();
    } finally {
        delete process.env.ADMIN_EXTRAS;
    }
    assert.equal(reconciliation.status, 200);
    const entries = (await reconciliation.json()).data;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, attemptId);
    assert.equal(entries[0].orderPaymentStatus, "UNPAID");
});

test("expiry racing a signed provider success releases inventory once and never pays late", async () => {
    const attemptId = "a".repeat(32);
    state.paymentAttempts.get(attemptId).provider = "VNPAY";
    const fields = vnpayFields(attemptId);
    fields.vnp_SecureHash = signVnPay(fields);
    const query = new URLSearchParams(fields);

    const [statusResponse, callbackResponse] = await Promise.all([
        fetch(`${baseUrl}/api/payments/attempts/${attemptId}`, { headers: headersFor() }),
        fetch(`${baseUrl}/api/payments/vnpay/ipn?${query}`)
    ]);

    assert.equal(statusResponse.status, 200);
    assert.ok(["EXPIRED", "LATE_SUCCESS"].includes((await statusResponse.json()).data.status));
    assert.equal((await callbackResponse.json()).RspCode, "00");
    assert.equal(state.paymentAttempts.get(attemptId).status, "LATE_SUCCESS");
    assert.ok(state.paymentAttempts.get(attemptId).inventoryReleasedAt);
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "UNPAID");
    assert.equal(state.productVariants.get(1).stock, 1);
});

test("timely signed VNPay success marks the order paid idempotently", async () => {
    const attemptId = "a".repeat(32);
    state.paymentAttempts.get(attemptId).provider = "VNPAY";
    state.paymentAttempts.get(attemptId).expiresAt = new Date(Date.now() + 60_000);
    const fields = vnpayFields(attemptId);
    fields.vnp_SecureHash = signVnPay(fields);

    const response = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`);
    assert.equal((await response.json()).RspCode, "00");
    assert.equal(state.paymentAttempts.get(attemptId).status, "SUCCEEDED");
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "PAID");
    assert.equal(state.productVariants.get(1).stock, 0);

    const duplicate = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`);
    assert.equal((await duplicate.json()).RspCode, "00");
    assert.equal(state.productVariants.get(1).stock, 0);
});

const retryVnpay = () => fetch(`${baseUrl}/api/payments/orders/ORD-TEST-01/attempts`, {
    method: "POST",
    headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
    body: JSON.stringify({ provider: "VNPAY" })
});

test("VNPay payment URL carries a bank code only when VNPAY_BANK_CODE is set, and stays correctly signed", async () => {
    process.env.VNPAY_BANK_CODE = "VNPAYQR";
    try {
        const response = await retryVnpay();
        assert.equal(response.status, 201, await response.clone().text());
        const { data: attempt } = await response.json();
        const paymentUrl = new URL(attempt.paymentUrl);
        assert.equal(paymentUrl.searchParams.get("vnp_BankCode"), "VNPAYQR");
        const signedParams = Object.fromEntries(paymentUrl.searchParams.entries());
        const generatedSignature = signedParams.vnp_SecureHash;
        delete signedParams.vnp_SecureHash;
        assert.equal(generatedSignature, signVnPay(signedParams));
    } finally {
        delete process.env.VNPAY_BANK_CODE;
    }

    state = makeState(); // the first retry left a pending attempt on the order
    process.env.VNPAY_BANK_CODE = "bad code!";
    try {
        assert.equal((await retryVnpay()).status, 502, "an invalid bank code never reaches the gateway");
    } finally {
        delete process.env.VNPAY_BANK_CODE;
    }
});

test("VNPay retry API regenerates a hosted payment URL for the same order without forcing a payment method", async () => {
    const response = await retryVnpay();
    assert.equal(response.status, 201, await response.clone().text());
    const { data: attempt } = await response.json();
    assert.equal(attempt.orderId, "ORD-TEST-01");
    assert.equal(attempt.provider, "VNPAY");
    assert.match(attempt.qrDataUrl, /^data:image\/png;base64,/);
    const paymentUrl = new URL(attempt.paymentUrl);
    assert.equal(paymentUrl.origin, "https://pay.vnpay.vn");
    assert.equal(paymentUrl.pathname, "/vpcpay.html");
    assert.equal(paymentUrl.searchParams.has("vnp_BankCode"), false, "VNPay lets the customer pick the method");
    assert.equal(paymentUrl.searchParams.get("vnp_TxnRef"), attempt.id);
    assert.equal(paymentUrl.searchParams.get("vnp_Amount"), "10000000");
    const signedParams = Object.fromEntries(paymentUrl.searchParams.entries());
    const generatedSignature = signedParams.vnp_SecureHash;
    delete signedParams.vnp_SecureHash;
    assert.equal(generatedSignature, signVnPay(signedParams));
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "UNPAID");
    assert.equal(state.productVariants.get(1).stock, 0);
});

test("payment initiation uses the HTTPS origin when APP_ORIGIN also lists local HTTP origins", async () => {
    const httpsOrigin = process.env.APP_ORIGIN;
    // A non-HTTPS entry makes auth use unprefixed cookie names.
    const csrf = "csrf-token-for-payment-tests";
    const headers = {
        Cookie: `access_token=${tokenFor("user-test-01")}; csrf_token=${csrf}`,
        Origin: httpsOrigin,
        "x-csrf-token": csrf,
        "Content-Type": "application/json"
    };
    process.env.APP_ORIGIN = `http://localhost:3000,${httpsOrigin}`;
    try {
        const response = await fetch(`${baseUrl}/api/payments/orders/ORD-TEST-01/attempts`, {
            method: "POST",
            headers,
            body: JSON.stringify({ provider: "VNPAY" })
        });
        assert.equal(response.status, 201, await response.clone().text());
        const { data: attempt } = await response.json();
        const returnUrl = new URL(new URL(attempt.paymentUrl).searchParams.get("vnp_ReturnUrl"));
        assert.equal(returnUrl.origin, httpsOrigin);
    } finally {
        process.env.APP_ORIGIN = httpsOrigin;
    }
});

test("PAYMENT_ENV=sandbox builds VNPay sandbox URLs", async () => {
    process.env.PAYMENT_ENV = "sandbox";
    try {
        const vnpay = await fetch(`${baseUrl}/api/payments/orders/ORD-TEST-01/attempts`, {
            method: "POST",
            headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
            body: JSON.stringify({ provider: "VNPAY" })
        });
        assert.equal(vnpay.status, 201, await vnpay.clone().text());
        const paymentUrl = new URL((await vnpay.json()).data.paymentUrl);
        assert.equal(paymentUrl.origin + paymentUrl.pathname, "https://sandbox.vnpayment.vn/paymentv2/vpcpay.html");
    } finally {
        process.env.PAYMENT_ENV = "production";
    }
});

test("MoMo and bank transfer are no longer accepted, at checkout or for a payment retry", async () => {
    state = makeState({ stock: 5 });
    for (const paymentMethod of ["MOMO", "BANKING"]) {
        const response = await fetch(`${baseUrl}/api/checkout/1`, {
            method: "POST",
            headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
            body: JSON.stringify({
                quantity: 1,
                customerName: "Test Buyer",
                customerPhone: "0901234567",
                customerAddress: "123 Test Street",
                paymentMethod
            })
        });
        assert.equal(response.status, 400, paymentMethod);
    }
    assert.equal(state.orders.size, 1);
    assert.equal(state.productVariants.get(1).stock, 5);

    const retry = await fetch(`${baseUrl}/api/payments/orders/ORD-TEST-01/attempts`, {
        method: "POST",
        headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "MOMO" })
    });
    assert.equal(retry.status, 400);
    assert.equal((await retry.json()).error.code, "PAYMENT_METHOD_INVALID");
    assert.equal(state.paymentAttempts.size, 1);

    const callback = await fetch(`${baseUrl}/api/payments/momo/callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}"
    });
    assert.equal(callback.status, 404);
});

test("retry rejects when inventory was sold after an expired attempt released its reservation", async () => {
    const attemptId = "a".repeat(32);
    const expiredResponse = await fetch(`${baseUrl}/api/payments/attempts/${attemptId}`, {
        headers: headersFor()
    });
    assert.equal(expiredResponse.status, 200);
    assert.equal((await expiredResponse.json()).data.status, "EXPIRED");
    assert.equal(state.productVariants.get(1).stock, 1);

    state.productVariants.get(1).stock = 0;
    const retry = await fetch(`${baseUrl}/api/payments/orders/ORD-TEST-01/attempts`, {
        method: "POST",
        headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "VNPAY" })
    });
    assert.equal(retry.status, 409);
    assert.equal((await retry.json()).error.code, "PAYMENT_STOCK_UNAVAILABLE");
    assert.equal(state.paymentAttempts.size, 1);
    assert.equal(state.paymentAttempts.get(attemptId).status, "EXPIRED");
    assert.equal(state.productVariants.get(1).stock, 0);
});

test("callback rejects invalid signatures without changing order or inventory", async () => {
    const fields = vnpayFields("a".repeat(32));
    fields.vnp_SecureHash = "0".repeat(128);
    const response = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).RspCode, "97");
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "UNPAID");
    assert.equal(state.paymentAttempts.get("a".repeat(32)).status, "PENDING");
    assert.equal(state.productVariants.get(1).stock, 0);
});

test("signed VNPay amount mismatch and unknown attempt cannot mutate payment state", async () => {
    const attemptId = "a".repeat(32);
    state.paymentAttempts.get(attemptId).provider = "VNPAY";
    const wrongAmount = vnpayFields(attemptId);
    wrongAmount.vnp_Amount = "10000100";
    wrongAmount.vnp_SecureHash = signVnPay(wrongAmount);
    const mismatch = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(wrongAmount)}`);
    assert.equal((await mismatch.json()).RspCode, "04");
    assert.equal(state.paymentAttempts.get(attemptId).status, "PENDING");
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "UNPAID");
    assert.equal(state.productVariants.get(1).stock, 0);

    const unknownAttempt = vnpayFields("b".repeat(32));
    unknownAttempt.vnp_SecureHash = signVnPay(unknownAttempt);
    const notFound = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(unknownAttempt)}`);
    assert.equal((await notFound.json()).RspCode, "01");
    assert.equal(state.paymentAttempts.get(attemptId).status, "PENDING");
    assert.equal(state.productVariants.get(1).stock, 0);
});

test("signed VNPay failure releases reserved stock once and leaves the order unpaid", async () => {
    const attemptId = "a".repeat(32);
    state.paymentAttempts.get(attemptId).provider = "VNPAY";
    state.paymentAttempts.get(attemptId).expiresAt = new Date(Date.now() + 60_000);
    const fields = vnpayFields(attemptId);
    fields.vnp_ResponseCode = "24";
    fields.vnp_TransactionStatus = "24";
    fields.vnp_SecureHash = signVnPay(fields);

    const failed = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`);
    assert.equal((await failed.json()).RspCode, "00");
    assert.equal(state.paymentAttempts.get(attemptId).status, "FAILED");
    assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "UNPAID");
    assert.equal(state.productVariants.get(1).stock, 1);

    const duplicate = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`);
    assert.equal((await duplicate.json()).RspCode, "00");
    assert.equal(state.productVariants.get(1).stock, 1);
});

test("initial checkout keeps COD working and passes VNPay checkout IP", async () => {
    state = makeState({ stock: 5 });
    const checkout = async (paymentMethod) => fetch(`${baseUrl}/api/checkout/1`, {
        method: "POST",
        headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
        body: JSON.stringify({
            quantity: 1,
            customerName: "Test Buyer",
            customerPhone: "0901234567",
            customerAddress: "123 Test Street",
            paymentMethod
        })
    });

    const codResponse = await checkout("COD");
    assert.equal(codResponse.status, 201);
    const codOrder = (await codResponse.json()).data;
    assert.equal(codOrder.paymentMethod, "Thanh toán khi nhận hàng (COD)");
    assert.equal(codOrder.paymentStatus, "UNPAID");
    assert.equal(codOrder.paymentAttempt, undefined);

    const vnPayResponse = await checkout("VNPAY");
    assert.equal(vnPayResponse.status, 201);
    const vnPayOrder = (await vnPayResponse.json()).data;
    assert.equal(vnPayOrder.paymentMethod, "VNPAY");
    assert.equal(vnPayOrder.paymentAttempt.status, "PENDING");
    assert.equal(new URL(vnPayOrder.paymentAttempt.paymentUrl).searchParams.get("vnp_IpAddr"), "127.0.0.1");
    assert.equal(vnPayOrder.orderStatus, "PENDING");
    assert.equal(vnPayOrder.paymentStatus, "UNPAID");
});

test("checkout uses the selected variant price and stock and snapshots its SKU and options", async () => {
    state = makeState({ stock: 5 });
    state.productVariants.set(2, {
        id: 2,
        productId: 1,
        sku: "TEST-BLUE",
        price: 200_000,
        stock: 3,
        isActive: true,
        combinationKey: "blue",
        optionValues: [{
            optionValue: {
                value: "Blue",
                isActive: true,
                option: { name: "Color", isActive: true }
            }
        }]
    });

    const response = await fetch(`${baseUrl}/api/checkout/2`, {
        method: "POST",
        headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
        body: JSON.stringify({
            quantity: 2,
            customerName: "Test Buyer",
            customerPhone: "0901234567",
            customerAddress: "123 Test Street",
            paymentMethod: "COD"
        })
    });

    assert.equal(response.status, 201);
    const order = (await response.json()).data;
    assert.equal(order.subtotal, 400_000);
    assert.equal(order.items[0].variantId, 2);
    assert.equal(order.items[0].sku, "TEST-BLUE");
    assert.deepEqual(order.items[0].options, { Color: "Blue" });
    assert.equal(state.productVariants.get(1).stock, 5);
    assert.equal(state.productVariants.get(2).stock, 1);

    const savedItem = state.orderItems.find((item) => item.variantId === 2);
    assert.equal(savedItem.skuSnapshot, "TEST-BLUE");
    assert.deepEqual(JSON.parse(savedItem.optionsSnapshot), { Color: "Blue" });
});

test("provider initialization failure preserves the same unpaid order and releases its reservation", async () => {
    state = makeState({ stock: 5 });
    const vnpay = require("../src/services/payment-providers/vnpay");
    const originalCreate = vnpay.createPayment;
    vnpay.createPayment = async () => { throw new Error("mock VNPay outage"); };
    try {
        const response = await fetch(`${baseUrl}/api/checkout/1`, {
            method: "POST",
            headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
            body: JSON.stringify({
                quantity: 1,
                customerName: "Test Buyer",
                customerPhone: "0901234567",
                customerAddress: "123 Test Street",
                paymentMethod: "VNPAY"
            })
        });
        assert.equal(response.status, 201);
        const order = (await response.json()).data;
        assert.equal(order.orderStatus, "PENDING");
        assert.equal(order.paymentStatus, "UNPAID");
        assert.equal(order.paymentAttempt.status, "FAILED");
        assert.equal(state.orders.get(order.id).paymentStatus, "UNPAID");
        assert.equal(state.productVariants.get(1).stock, 5);
    } finally {
        vnpay.createPayment = originalCreate;
    }
});

// ===== Order status history =====

const postCheckout = (paymentMethod, extra = {}) => fetch(`${baseUrl}/api/checkout/1`, {
    method: "POST",
    headers: { ...headersFor("user-test-01", "user", true), "Content-Type": "application/json" },
    body: JSON.stringify({
        quantity: 1,
        customerName: "Test Buyer",
        customerPhone: "0901234567",
        customerAddress: "123 Test Street",
        paymentMethod,
        ...extra
    })
});

const patchStatus = (orderId, status) => fetch(`${baseUrl}/api/orders/${orderId}/status`, {
    method: "PATCH",
    headers: { ...headersFor("admin-test-01", "admin", true), "Content-Type": "application/json" },
    body: JSON.stringify({ status })
});

const historyOf = async (orderId, id = "user-test-01", role = "user") => {
    const response = await fetch(`${baseUrl}/api/orders/${orderId}`, { headers: headersFor(id, role) });
    assert.equal(response.status, 200);
    return (await response.json()).data.statusHistory;
};

test("a new order starts its history with PENDING, and each real status change appends a row", async () => {
    state = makeState({ stock: 5 });
    const order = (await (await postCheckout("COD")).json()).data;
    assert.deepEqual((await historyOf(order.id)).map((entry) => entry.status), ["PENDING"]);

    assert.equal((await patchStatus(order.id, "PROCESSING")).status, 200);
    assert.equal((await patchStatus(order.id, "SHIPPED")).status, 200);
    const history = await historyOf(order.id);
    assert.deepEqual(history.map((entry) => entry.status), ["SHIPPED", "PROCESSING", "PENDING"]);
    for (const entry of history) assert.ok(!Number.isNaN(Date.parse(entry.at)));
    // The administrator reads the same detail endpoint and sees the same timeline.
    assert.deepEqual(await historyOf(order.id, "admin-test-01", "admin"), history);
});

test("a status change to the current status does not append a history row", async () => {
    state = makeState({ stock: 5 });
    const order = (await (await postCheckout("COD")).json()).data;
    assert.equal((await patchStatus(order.id, "PROCESSING")).status, 200);
    assert.equal((await patchStatus(order.id, "PROCESSING")).status, 200);
    assert.deepEqual((await historyOf(order.id)).map((entry) => entry.status), ["PROCESSING", "PENDING"]);
});

test("a rejected transition and a payment-status change leave the history untouched", async () => {
    state = makeState({ stock: 5 });
    const order = (await (await postCheckout("COD")).json()).data;
    assert.equal((await patchStatus(order.id, "DELIVERED")).status, 400);
    const paymentStatus = await fetch(`${baseUrl}/api/orders/${order.id}/payment-status`, {
        method: "PATCH",
        headers: { ...headersFor("admin-test-01", "admin", true), "Content-Type": "application/json" },
        body: JSON.stringify({ status: "PAID" })
    });
    assert.equal(paymentStatus.status, 200);
    assert.deepEqual((await historyOf(order.id)).map((entry) => entry.status), ["PENDING"]);
});

test("cancelling an order appends CANCELLED once, even when cancelled again", async () => {
    state = makeState({ stock: 5 });
    const order = (await (await postCheckout("COD")).json()).data;
    assert.equal((await patchStatus(order.id, "CANCELLED")).status, 200);
    assert.equal((await patchStatus(order.id, "CANCELLED")).status, 200);
    assert.deepEqual((await historyOf(order.id)).map((entry) => entry.status), ["CANCELLED", "PENDING"]);
});

// ===== Order confirmation email =====

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

// Sends a signed VNPay IPN for the attempt and resolves to the RspCode VNPay would read ("00" = accepted).
const vnpayIpn = async (attemptId, responseCode = "00") => {
    const fields = { ...vnpayFields(attemptId), vnp_ResponseCode: responseCode, vnp_TransactionStatus: responseCode };
    fields.vnp_SecureHash = signVnPay(fields);
    const response = await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`);
    assert.equal(response.status, 200);
    return (await response.json()).RspCode;
};

const livePendingAttempt = () => {
    const attempt = state.paymentAttempts.get("a".repeat(32));
    attempt.expiresAt = new Date(Date.now() + 60_000);
    return attempt.id;
};

test("a COD order sends one confirmation to the account email with the order details", async () => {
    state = makeState({ stock: 5 });
    state.productVariants.get(1).price = 20_000_000;
    const response = await postCheckout("COD", { customerName: "Tèo <b>&</b>", note: "x" });
    assert.equal(response.status, 201);
    const order = (await response.json()).data;
    await settle();

    assert.equal(sentMail.length, 1);
    const [mail] = sentMail;
    assert.equal(mail.to, "buyer@example.test");
    assert.equal(mail.from, "Digi-Shop <shop@example.test>");
    assert.ok(mail.subject.includes(order.id));
    for (const needle of [order.id, "Test item", "20.000.000đ", "123 Test Street", "Thanh toán khi nhận hàng (COD)"]) {
        assert.ok(mail.text.includes(needle), `text lacks ${needle}`);
        assert.ok(mail.html.includes(needle), `html lacks ${needle}`);
    }
    assert.match(mail.text, /Tạm tính: 20\.000\.000đ/);
    assert.match(mail.text, /Giảm giá: 0đ/);
    // Prices include 10% VAT: 20.000.000 * 10 / 110, rounded. The 20.100.000đ total earns 2.010 points.
    assert.match(mail.text, /Đã bao gồm VAT 10%: 1\.818\.182đ/);
    assert.ok(mail.html.includes("Đã bao gồm VAT 10%"));
    assert.match(mail.text, /sẽ nhận được 2\.010 điểm thưởng.*sau khi đơn hàng được giao thành công/);
    assert.doesNotMatch(mail.text, /Điểm đã dùng/);
    assert.match(mail.text, new RegExp(`Tổng cộng: ${order.totalPrice.toLocaleString("en-US").replace(/,/g, "\\.")}đ`));
    // User-supplied values are escaped in the HTML.
    assert.ok(mail.html.includes("Tèo &lt;b&gt;&amp;&lt;/b&gt;"));
    assert.ok(!mail.html.includes("<b>&</b>"));
});

test("a VNPay order is confirmed once when payment succeeds, and repeated IPNs send nothing more", async () => {
    const attemptId = livePendingAttempt();
    assert.equal(await vnpayIpn(attemptId), "00");
    await settle();
    assert.equal(sentMail.length, 1);
    assert.equal(sentMail[0].to, "buyer@example.test");
    assert.ok(sentMail[0].text.includes("ORD-TEST-01"));

    assert.equal(await vnpayIpn(attemptId), "00");
    assert.equal(await vnpayIpn(attemptId), "00");
    await settle();
    assert.equal(sentMail.length, 1);
});

test("a VNPay order is confirmed once on a signed success and not again on the repeated IPN", async () => {
    const attemptId = livePendingAttempt();
    state.paymentAttempts.get(attemptId).provider = "VNPAY";
    const fields = vnpayFields(attemptId);
    fields.vnp_SecureHash = signVnPay(fields);
    for (let call = 0; call < 2; call += 1) {
        assert.equal((await (await fetch(`${baseUrl}/api/payments/vnpay/ipn?${new URLSearchParams(fields)}`)).json()).RspCode, "00");
    }
    await settle();
    assert.equal(sentMail.length, 1);
});

test("no confirmation is sent while a VNPay order is awaiting payment, after a failed payment, or on a late success", async () => {
    state = makeState({ stock: 5 });
    const created = await postCheckout("VNPAY");
    assert.equal(created.status, 201);
    await settle();
    assert.equal(sentMail.length, 0);

    // A provider failure.
    const failedAttempt = livePendingAttempt();
    assert.equal(await vnpayIpn(failedAttempt, "24"), "00");
    // A success that arrives after the attempt expired (LATE_SUCCESS).
    state.paymentAttempts.set("b".repeat(32), {
        ...state.paymentAttempts.get(failedAttempt), id: "b".repeat(32), status: "PENDING", expiresAt: new Date(Date.now() - 1000), completedAt: null
    });
    assert.equal(await vnpayIpn("b".repeat(32)), "00");
    assert.equal(state.paymentAttempts.get("b".repeat(32)).status, "LATE_SUCCESS");
    await settle();
    assert.equal(sentMail.length, 0);
});

test("an SMTP failure is logged and never fails the checkout or the payment callback", async () => {
    smtpDown = true;
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args.join(" "));
    try {
        state = makeState({ stock: 5 });
        const cod = await postCheckout("COD");
        assert.equal(cod.status, 201);
        assert.equal((await cod.json()).success, true);

        const attemptId = livePendingAttempt();
        assert.equal(await vnpayIpn(attemptId), "00");
        assert.equal(state.orders.get("ORD-TEST-01").paymentStatus, "PAID");
        await settle();
    } finally {
        console.error = originalError;
    }
    assert.equal(sentMail.length, 0);
    assert.equal(logged.filter((line) => line.includes("confirmation email")).length, 2);
});

test("an order whose account has no email address is skipped without error", async () => {
    delete state.users.get("user-test-01").email;
    const attemptId = livePendingAttempt();
    assert.equal(await vnpayIpn(attemptId), "00");
    await settle();
    assert.equal(sentMail.length, 0);
});

test("the confirmation shows points used and their value when the order redeemed points", () => {
    const { renderOrderConfirmation } = require("../src/auth/mailer");
    const { text, html } = renderOrderConfirmation({
        id: "ORD-P", createdAt: new Date().toISOString(), customer: {}, items: [],
        subtotal: 1_100_000, shippingFee: 100_000, discount: 0, pointsRedeemed: 100, pointsDiscount: 100_000, pointsEarned: 110, totalPrice: 1_100_000
    });
    assert.match(text, /Đã bao gồm VAT 10%: 100\.000đ/);
    assert.match(text, /Điểm đã dùng \(100 điểm\): -100\.000đ/);
    assert.match(text, /sẽ nhận được 110 điểm thưởng.*110\.000đ.*sau khi đơn hàng được giao thành công/);
    assert.doesNotMatch(text, /dùng được ngay/);
    assert.ok(html.includes("Điểm đã dùng (100 điểm)"));
});

test("the confirmation words the points by when they are added: after payment online, already added once credited", () => {
    const { renderOrderConfirmation } = require("../src/auth/mailer");
    const base = { id: "ORD-W", createdAt: new Date().toISOString(), customer: {}, items: [], subtotal: 100_000, shippingFee: 0, discount: 0, pointsEarned: 10, totalPrice: 100_000 };
    assert.match(renderOrderConfirmation({ ...base, paymentMethod: "VNPAY" }).text, /sẽ nhận được 10 điểm thưởng.*sau khi thanh toán thành công/);
    assert.match(renderOrderConfirmation({ ...base, paymentMethod: "COD" }).text, /sau khi đơn hàng được giao thành công/);
    assert.match(renderOrderConfirmation({ ...base, paymentMethod: "COD", pointsCredited: true }).text, /đã được cộng vào tài khoản/);
});
