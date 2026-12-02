const { test, expect } = require("@playwright/test");
const { PRODUCT_ID, PRODUCT_NAME, ready, addToCart } = require("./helpers");

test.describe("Storefront", () => {
    test("home page loads with the assistant button and the health endpoint answers", async ({ page, request }) => {
        expect((await request.get("/healthz")).status()).toBe(200);
        await page.goto("/");
        await ready(page);
        await expect(page.getByRole("link", { name: /Xem tất cả sản phẩm/ })).toBeVisible();
        await expect(page.getByRole("button", { name: "Trợ lý mua sắm" })).toBeVisible();
    });

    test("catalog lists products and the name search narrows them", async ({ page }) => {
        await page.goto("/catalog.html");
        await expect(page.getByText(PRODUCT_NAME).first()).toBeVisible();
        const search = page.getByLabel("Tìm theo tên").first();
        if (!(await search.isVisible())) await page.getByRole("button", { name: /Lọc/ }).click();
        await search.fill("MacBook Air M3");
        await expect(page.getByText(PRODUCT_NAME).first()).toBeVisible();
        await expect(page.getByText("MSI Katana 15 B13V")).toHaveCount(0);
    });

    test("product page shows the description, the specification table and variant options", async ({ page }) => {
        await page.goto(`/product_info.html?id=${PRODUCT_ID}`);
        await expect(page.getByRole("heading", { name: PRODUCT_NAME })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Thông số kỹ thuật" })).toBeVisible();
        await expect(page.getByText("Trọng lượng").first()).toBeVisible();
        await expect(page.getByRole("button", { name: "16GB/256GB" })).toBeVisible();
        await expect(page.getByRole("button", { name: "16GB/512GB" })).toBeVisible();
    });

    test("a variant goes into the cart and its quantity can be raised", async ({ page }) => {
        await addToCart(page);
        await page.goto("/cart.html");
        await expect(page.getByText(PRODUCT_NAME).first()).toBeVisible();
        await expect(page.locator(".cart-item__qty").first()).toHaveText("1");
        await page.getByRole("button", { name: "Tăng số lượng" }).first().click();
        await expect(page.locator(".cart-item__qty").first()).toHaveText("2");
    });
});
