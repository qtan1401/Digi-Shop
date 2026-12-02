const { test, expect } = require("@playwright/test");
const { ready } = require("./helpers");

const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe("Phone layout", () => {
    for (const path of ["/", "/catalog.html", "/product_info.html?id=301", "/cart.html"]) {
        test(`${path} has no horizontal scroll`, async ({ page }) => {
            await page.goto(path);
            await ready(page);
            expect(await noHorizontalScroll(page)).toBe(true);
        });
    }

    test("the assistant fills the screen on a phone and still closes", async ({ page }) => {
        await page.goto("/catalog.html");
        await ready(page);
        await page.getByRole("button", { name: "Trợ lý mua sắm" }).click();
        const panel = page.getByRole("dialog", { name: "Trợ lý mua sắm" });
        await expect(panel).toBeVisible();
        const box = await panel.boundingBox();
        expect(box.width).toBeGreaterThanOrEqual(page.viewportSize().width - 1);
        expect(await noHorizontalScroll(page)).toBe(true);
        await page.getByRole("button", { name: "Đóng trợ lý" }).click();
        await expect(panel).toBeHidden();
    });
});
