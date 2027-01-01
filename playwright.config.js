// End-to-end browser tests (courses#55). The site is served by scripts/serve_dev.py with its
// mock API; every request off localhost is answered from a local copy or refused (see
// test/e2e/fixtures.js), so a run makes no live network calls. Run: npm run test:e2e
const { defineConfig } = require("@playwright/test");

const PORT = Number(process.env.E2E_PORT || 8099);

module.exports = defineConfig({
  testDir: "test/e2e",
  testMatch: /.*\.spec\.js$/,
  timeout: 60000,
  expect: { timeout: 10000 },
  fullyParallel: false,
  // One worker: the mock API keeps its state (saved courses, times) in one server process.
  workers: 1,
  // Flaky specs are fixed, not retried (courses#55).
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    viewport: { width: 1300, height: 850 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: `python scripts/serve_dev.py --port ${PORT} --no-reload --no-build`,
    url: `http://localhost:${PORT}/index.html`,
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
