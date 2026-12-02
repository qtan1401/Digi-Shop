const { test, expect } = require("@playwright/test");
const { REMOTE, addToCart, goToConfirm, uniqueEmail } = require("./helpers");

const fillShipping = async (page, email) => {
    await page.locator("#customer-email").fill(email);
    await page.locator("#customer-name").fill("Nguyễn E2E");
    await page.locator("#customer-phone").fill("0901234567");
    await page.locator("#customer-address").fill("12 Nguyễn Trãi, Thanh Xuân, Hà Nội");
};

const next = (page) => page.locator(".checkout-steps__next:visible").click();

test.describe("Checkout", () => {
    test("the payment step offers only COD and VNPay", async ({ page }) => {
        await addToCart(page);
        await page.goto("/checkouts.html?source=cart");
        await fillShipping(page, uniqueEmail("methods"));
        await next(page);
        const options = await page.locator("#payment-method option").allTextContents();
        expect(options).toEqual(["Thanh toán khi nhận hàng (COD)", "VNPay QR"]);
    });

    test("a guest places a COD order in three steps and sees the confirmation", async ({ page }) => {
        test.skip(REMOTE && process.env.E2E_ALLOW_WRITES !== "1", "places a real order on a deployed site: set E2E_ALLOW_WRITES=1");
        await addToCart(page);
        await page.goto("/checkouts.html?source=cart");
        await fillShipping(page, uniqueEmail("cod"));
        await next(page);
        await page.locator("#payment-method").selectOption("COD");
        await goToConfirm(page);
        await expect(page.locator("#checkout-review")).toContainText("Nguyễn E2E");
        await page.locator("#btn-checkout").click();
        await expect(page.getByText("Đặt hàng thành công!")).toBeVisible({ timeout: 20_000 });
        await expect(page.getByText(/ORD-[A-Z0-9]+-[A-Z0-9]+/).first()).toBeVisible();
    });

    test("a valid voucher lowers the total and a wrong one is refused", async ({ page }) => {
        await addToCart(page);
        await page.goto("/checkouts.html?source=cart");
        await fillShipping(page, uniqueEmail("voucher"));
        await next(page);
        const total = async () => (await page.locator(".checkout-summary__toggle-total").innerText()).replace(/\D/g, "");
        await expect.poll(total).not.toBe("");
        const before = Number(await total());
        await page.locator("#vc-input").fill("NEW10");
        await page.getByRole("button", { name: "Áp dụng" }).click();
        await expect(page.locator(".vc-chip__code", { hasText: "NEW10" })).toBeVisible();
        await expect.poll(async () => Number(await total())).toBeLessThan(before);
        await page.locator("#vc-input").fill("ZZZZZ");
        await page.getByRole("button", { name: "Áp dụng" }).click();
        await expect(page.locator("#vc-error-slot, #vc-input-error").first()).not.toBeEmpty();
    });

    test("the checkout form blocks an invalid phone number", async ({ page }) => {
        await addToCart(page);
        await page.goto("/checkouts.html?source=cart");
        await fillShipping(page, uniqueEmail("phone"));
        await page.locator("#customer-phone").fill("123");
        await next(page);
        await expect(page.locator("#checkout-step-shipping")).toBeVisible();
        await expect(page.locator("#checkout-step-payment")).toBeHidden();
    });
});
