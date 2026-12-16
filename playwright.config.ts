import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/e2e',
  use: { baseURL: 'http://127.0.0.1:3000', launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {} },
  webServer: process.env.PRESSPELL_EXTERNAL_WEB === '1' ? undefined : { command: 'node apps/web/node_modules/next/dist/bin/next start apps/web --port 3000', url: 'http://127.0.0.1:3000/health/live', reuseExistingServer: false, timeout: 30000 }
});
