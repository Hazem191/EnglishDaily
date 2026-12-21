import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.E2E_PORT || 3100);

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  globalSetup: './tests/global-setup.js',
  use: {
    baseURL: `http://localhost:${PORT}`,
    headless: true,
    // Uses the Chrome installed on the machine. On CI without Chrome, drop this
    // line after `npx playwright install chromium`.
    channel: process.env.E2E_BROWSER_CHANNEL || 'chrome'
  },
  webServer: {
    command: 'node server.js',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
    env: {
      PORT: String(PORT),
      LOCAL_DATA_DIR: '.test-data',
      SESSION_SECRET: 'e2e-session-secret'
    }
  }
});
