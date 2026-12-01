const assert = require("node:assert/strict");
const { after, before, test } = require("node:test");

process.env.APP_ORIGIN = "https://chat.example.test";
process.env.JWT_ACCESS_SECRET = "integration-test-secret-that-is-more-than-thirty-two-bytes";

const app = require("../src/app");
const chatService = require("../src/services/chat.service");

const CSRF = "csrf-token-for-chat-tests";
let server;
let baseUrl;
let originalAnswer;
const received = [];

before(async () => {
    originalAnswer = chatService.answer;
    // The HTTP layer is under test here; the service itself is covered in chat.test.js.
    chatService.answer = async (input) => {
        received.push(input);
        if (input.message === "") throw Object.assign(new Error("Vui lòng nhập câu hỏi."), { statusCode: 400, code: "CHAT_INVALID" });
        return { mode: "ai", reply: "Xin chào", products: [] };
    };
    server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    chatService.answer = originalAnswer;
    if (server) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
});

const ask = (body, { csrf = true } = {}) => fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: {
        "Content-Type": "application/json",
        Origin: process.env.APP_ORIGIN,
        Cookie: `__Host-csrf_token=${CSRF}`,
        ...(csrf ? { "x-csrf-token": CSRF } : {})
    },
    body: JSON.stringify(body)
});

test("POST /api/chat needs the CSRF token, answers a guest, rejects an empty question and is rate limited per IP", async () => {
    assert.equal((await ask({ message: "hi" }, { csrf: false })).status, 403);

    const ok = await ask({ message: "laptop nhẹ", history: [{ role: "user", text: "chào" }] });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { success: true, data: { mode: "ai", reply: "Xin chào", products: [] } });
    assert.deepEqual(received.at(-1), { message: "laptop nhẹ", history: [{ role: "user", text: "chào" }] });

    const empty = await ask({ message: "" });
    assert.equal(empty.status, 400);
    assert.equal((await empty.json()).error.code, "CHAT_INVALID");

    // 8 questions per minute per IP: two were counted above, so the ninth request overall is refused.
    const statuses = [];
    for (let index = 0; index < 7; index += 1) statuses.push((await ask({ message: `câu ${index}` })).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200, 429]);
});
