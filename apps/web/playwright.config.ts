import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (TEST_STRATEGY §1): real API + real web app + real PostgreSQL.
 * Required env: DATABASE_ADMIN_URL, DATABASE_URL, JWT_SECRET, TOTP_ENCRYPTION_KEY, PII_ENCRYPTION_KEY, PII_HMAC_KEY, CREDENTIAL_ENCRYPTION_KEY.
 * Both apps must be built first (npm run build -w @lsc/api && npm run build -w @lsc/web).
 */
const apiEnv = { ...process.env, NODE_ENV: 'test', PORT: '3000', LOG_LEVEL: 'warn' } as Record<string, string>;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  workers: 1,
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: { baseURL: 'http://localhost:3001', trace: 'retain-on-failure', locale: 'vi-VN' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    { command: 'node ../api/dist/main.js', url: 'http://localhost:3000/health', env: apiEnv, reuseExistingServer: false, timeout: 60_000 },
    {
      command: 'npx next start -p 3001',
      url: 'http://localhost:3001/login',
      env: { ...process.env, LSC_API_URL: 'http://localhost:3000/api/v1', NEXT_TELEMETRY_DISABLED: '1' } as Record<string, string>,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
