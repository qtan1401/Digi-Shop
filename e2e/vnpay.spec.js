const { test, expect } = require("@playwright/test");
const { REMOTE, addToCart, goToConfirm, uniqueEmail } = require("./helpers");

// Needs VNPay credentials on the server, so it only runs against a deployed site, and it places a real (unpaid) order
// that expires after five minutes: set E2E_BASE_URL and E2E_ALLOW_WRITES=1. Nothing is paid.
test.describe("VNPay payment", () => {
    test.skip(!REMOTE || process.env.E2E_ALLOW_WRITES !== "1", "needs a deployed site with VNPay keys and E2E_ALLOW_WRITES=1");

    test("a VNPay order shows a QR and a link to the VNPay sandbox page, which loads", async ({ page }) => {
        await addToCart(page);
        await page.goto("/checkouts.html?source=cart");
        await page.locator("#customer-email").fill(uniqueEmail("vnpay"));
        await page.locator("#customer-name").fill("Nguyễn E2E");
        await page.locator("#customer-phone").fill("0901234567");
        await page.locator("#customer-address").fill("12 Nguyễn Trãi, Thanh Xuân, Hà Nội");
        await page.locator(".checkout-steps__next:visible").click();
        await page.locator("#payment-method").selectOption("VNPAY");
        await goToConfirm(page);
        await page.locator("#btn-checkout").click();

        const panel = page.locator("#payment-attempt-panel");
        await expect(panel).toBeVisible({ timeout: 30_000 });
        await expect(panel.getByRole("heading", { name: "Chờ thanh toán" })).toBeVisible();
        await expect(panel.locator("img.payment-qr")).toBeVisible();
        const qr = await panel.locator("img.payment-qr").evaluate((img) => ({ ok: img.complete && img.naturalWidth > 100, src: img.src.slice(0, 22) }));
        expect(qr).toEqual({ ok: true, src: "data:image/png;base64," });

        const link = panel.getByRole("link", { name: /Mở trang VNPay/ });
        const href = await link.getAttribute("href");
        const url = new URL(href);
        expect(url.origin + url.pathname).toBe("https://sandbox.vnpayment.vn/paymentv2/vpcpay.html");
        expect(url.searchParams.get("vnp_Amount")).toMatch(/^\d+$/);
        expect(url.searchParams.get("vnp_ReturnUrl")).toContain("/checkouts.html?paymentAttemptId=");
        expect(url.searchParams.get("vnp_SecureHash")).toMatch(/^[a-f0-9]{128}$/i);

        // Open the VNPay page the way the button does; read it, never pay.
        const popup = page.waitForEvent("popup");
        await link.click();
        const vnpayPage = await popup;
        await vnpayPage.waitForLoadState("domcontentloaded");
        expect(vnpayPage.url()).toContain("sandbox.vnpayment.vn");
        await vnpayPage.screenshot({ path: "test-results/vnpay-gateway.png" });
        // The gateway page itself must accept the request: these are VNPay's own error notices.
        await expect(vnpayPage.locator("body")).not.toContainText(/không được hỗ trợ|Sai chữ ký|Invalid signature|không tồn tại|không hợp lệ/i);
        await vnpayPage.screenshot({ path: "test-results/vnpay-gateway.png" });
    });
});
