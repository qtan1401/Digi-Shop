// Shared helpers for the E2E specs.
const { expect } = require("@playwright/test");

const PRODUCT_ID = 301; // MacBook Air M3 13 inch in the seed
const PRODUCT_NAME = "MacBook Air M3 13 inch";

// Lets the storefront finish loading its session and catalog data.
const ready = async (page) => {
    await page.waitForLoadState("networkidle");
};

// Adds the first in-stock variant of a product to the guest cart through the product page.
const addToCart = async (page, productId = PRODUCT_ID) => {
    await page.goto(`/product_info.html?id=${productId}`);
    await expect(page.getByRole("button", { name: "Thêm vào giỏ" })).toBeVisible();
    await page.getByRole("button", { name: "Thêm vào giỏ" }).click();
    await expect.poll(async () => page.locator("#cart-badge").innerText()).not.toBe("0");
};

// The payment step refuses "Tiếp tục" while the voucher and points quote is still loading (slower on a deployed site),
// so click again until the confirmation step opens.
const goToConfirm = async (page) => {
    await expect(async () => {
        await page.locator(".checkout-steps__next:visible").click();
        await expect(page.locator("#checkout-step-confirm")).toBeVisible({ timeout: 3_000 });
    }).toPass({ timeout: 40_000 });
};

const REMOTE = Boolean(process.env.E2E_BASE_URL);
// Against a deployed site, E2E_EMAIL=you@gmail.com sends mail to plus-addresses of that inbox instead of a dead domain.
const uniqueEmail = (label) => {
    const [user, domain] = String(process.env.E2E_EMAIL || "").split("@");
    return user && domain ? `${user}+e2e-${label}-${Date.now()}@${domain}` : `e2e-${label}-${Date.now()}@example.test`;
};

module.exports = { PRODUCT_ID, PRODUCT_NAME, REMOTE, ready, addToCart, goToConfirm, uniqueEmail };
