// End-to-end tests (npm run test:e2e). Playwright starts its own server on port 3100 against the database in .env,
// with mail pointed at a closed port (nothing is sent) and the AI key blanked (the assistant answers in fallback mode).
// Each run records a video, a trace and a screenshot of every test under test-results/, and an HTML report.
const { defineConfig, devices } = require("@playwright/test");

const PORT = 3100;
// E2E_BASE_URL=https://<site> runs the same specs against a deployed site: no local server, longer timeouts for a cold
// free-tier start. Specs that write data (placing an order) then need E2E_ALLOW_WRITES=1.
const REMOTE = process.env.E2E_BASE_URL ? process.env.E2E_BASE_URL.replace(/\/+$/, "") : "";
const ORIGIN = REMOTE || `http://localhost:${PORT}`;

module.exports = defineConfig({
    testDir: "./e2e",
    testMatch: "**/*.spec.js",
    fullyParallel: false,
    workers: 1,
    retries: 0,
    timeout: REMOTE ? 120_000 : 60_000,
    expect: { timeout: REMOTE ? 25_000 : 10_000 },
    reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
    outputDir: "test-results",
    use: {
        baseURL: ORIGIN,
        locale: "vi-VN",
        video: "on",
        trace: "on",
        screenshot: "on"
    },
    projects: [
        { name: "desktop", testIgnore: "**/mobile.spec.js", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } } },
        { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: "**/mobile.spec.js" }
    ],
    webServer: REMOTE ? undefined : {
        command: "node server.js",
        url: `${ORIGIN}/healthz`,
        reuseExistingServer: !process.env.CI,
        timeout: 60_000,
        env: {
            PORT: String(PORT),
            APP_ORIGIN: ORIGIN,
            RATE_LIMIT_STORE: "memory",
            REVIEW_EVENTS_MODE: "direct",
            SMTP_HOST: "127.0.0.1",
            SMTP_PORT: "9",
            SMTP_SECURE: "false",
            GEMINI_API_KEY: "",
            GROQ_API_KEY: "",
            GITHUB_MODELS_TOKEN: "",
            OPENROUTER_API_KEY: ""
        }
    }
});
