const { test, expect } = require("@playwright/test");
const { REMOTE, ready } = require("./helpers");

const openAssistant = async (page) => {
    await page.goto("/catalog.html");
    await ready(page);
    await page.getByRole("button", { name: "Trợ lý mua sắm" }).click();
    await expect(page.getByRole("dialog", { name: "Trợ lý mua sắm" })).toBeVisible();
};

const ask = async (page, text) => {
    await page.getByLabel("Câu hỏi cho trợ lý").fill(text);
    await page.getByRole("button", { name: "Gửi câu hỏi" }).click();
};

const macbook = {
    id: 301, name: "MacBook Air M3 13 inch", brand: "Apple", image: "", url: "/product_info.html?id=301",
    minPrice: 23990000, maxPrice: 27990000, reasons: []
};

test.describe("Shopping assistant", () => {
    test("without an AI key it still answers with matching products from the shop", async ({ page }) => {
        test.skip(REMOTE, "a deployed site has an AI key, so it answers with the model, not the fallback");
        await openAssistant(page);
        await ask(page, "laptop nhẹ dưới 35 triệu");
        await expect(page.getByText("Gợi ý theo bộ lọc, chưa qua AI.")).toBeVisible();
        await expect(page.locator(".cw-card").first()).toBeVisible();
        await expect(page.locator(".cw-card__name").first()).toHaveAttribute("href", /\/product_info\.html\?id=\d+/);
        for (const price of await page.locator(".cw-card__price").allTextContents()) {
            expect(Number(price.replace(/\D/g, ""))).toBeLessThanOrEqual(35_000_000);
        }
    });

    test("reasons carry their source badge and cards open the product page", async ({ page }) => {
        await page.route("**/api/chat", async (route) => {
            await route.fulfill({
                json: {
                    success: true,
                    data: {
                        mode: "ai",
                        reply: "MacBook Air M3 hợp nhu cầu của bạn.",
                        products: [{ ...macbook, reasons: [{ text: "Nặng 1,24 kg", source: "thông số" }, { text: "Không quạt, yên tĩnh", source: "mô tả" }] }]
                    }
                }
            });
        });
        await openAssistant(page);
        await ask(page, "laptop yên tĩnh");
        await expect(page.getByText("MacBook Air M3 hợp nhu cầu của bạn.")).toBeVisible();
        await expect(page.locator(".cw-source", { hasText: "thông số" })).toBeVisible();
        await expect(page.locator(".cw-source", { hasText: "mô tả" })).toBeVisible();
        await page.locator(".cw-card__name").click();
        await expect(page).toHaveURL(/product_info\.html\?id=301/);
    });

    test("a follow-up sends the products of the previous answer, and reset clears the conversation", async ({ page }) => {
        const bodies = [];
        await page.route("**/api/chat", async (route) => {
            bodies.push(route.request().postDataJSON());
            await route.fulfill({ json: { success: true, data: { mode: "ai", reply: "ok", products: [macbook] } } });
        });
        await openAssistant(page);
        await ask(page, "laptop");
        await expect(page.locator(".cw-card")).toHaveCount(1);
        await ask(page, "so sánh 2 máy");
        await expect.poll(() => bodies.length).toBe(2);
        expect(bodies[1].history.at(-1)).toMatchObject({ role: "assistant", productIds: [301] });
        await page.getByRole("button", { name: "Bắt đầu cuộc trò chuyện mới" }).click();
        await expect(page.locator(".cw-msg--user")).toHaveCount(0);
    });

    test("an empty question is not sent and Escape closes the panel", async ({ page }) => {
        let calls = 0;
        await page.route("**/api/chat", (route) => { calls += 1; return route.abort(); });
        await openAssistant(page);
        await page.getByRole("button", { name: "Gửi câu hỏi" }).click();
        expect(calls).toBe(0);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog", { name: "Trợ lý mua sắm" })).toBeHidden();
    });
});
