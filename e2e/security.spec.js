const { test, expect } = require("@playwright/test");

test.describe("Access control and removed payment methods", () => {
    test("guests never get data from the admin APIs", async ({ request }) => {
        for (const path of ["/api/admin/dashboard", "/api/admin/users", "/api/admin/orders", "/api/admin/vouchers"]) {
            const response = await request.get(path);
            expect([401, 403, 404], path).toContain(response.status());
        }
    });

    test("the admin workspace is not served to a guest, who is sent to the admin login", async ({ page }) => {
        await page.goto("/admin/app");
        await expect(page).not.toHaveURL(/\/admin\/app$/);
        await expect(page.getByRole("heading", { name: /Không gian vận hành/ })).toBeVisible();
    });

    test("a write without the CSRF token is refused", async ({ request }) => {
        const response = await request.post("/api/chat", { data: { message: "xin chào" } });
        expect(response.status()).toBe(403);
    });

    test("the MoMo callback is gone", async ({ request }) => {
        expect((await request.post("/api/payments/momo/callback", { data: {} })).status()).toBe(404);
    });
});
