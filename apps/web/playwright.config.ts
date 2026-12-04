import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests (TEST_STRATEGY §1): real API + real web app + real PostgreSQL. They run only through the end-to-end
 * script, `npm run e2e:disposable` (packages/db/src/cli/e2e-disposable.ts), which makes a disposable database, writes
 * a handshake file and starts Playwright with the path of that file in LSC_E2E_HANDSHAKE and nothing else of its
 * environment but an allowlist (ADR-018 D8.4). This configuration refuses to load without a valid handshake, so a
 * Playwright started by hand against whatever the environment names does not start the servers.
 *
 * The API is started through the guard (apps/api/src/shared/infrastructure/e2e-guard.ts), which checks that the
 * database carries the marker of this run before it loads main.js, and gets its own environment from the handshake: its
 * DATABASE_URL is the URL of lsc_app in the file, and no PG*, TEST_*, NODE_OPTIONS or administrative URL.
 * Both apps must be built first (npm run build -w @lsc/api && npm run build -w @lsc/web).
 */
type Guard = {
  readHandshake: (file: string | undefined) => unknown;
  apiEnvironment: (handshake: unknown, file: string, port: number, parent: NodeJS.ProcessEnv) => Record<string, string>;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports -- reason: Playwright loads its configuration as CommonJS; the guard is the compiled API module that reads the handshake.
const guard = require('../api/dist/shared/infrastructure/e2e-guard.js') as Guard;

// Throws, and so stops the run before any server starts, when the file is missing or is not a handshake.
const handshakeFile = process.env.LSC_E2E_HANDSHAKE;
const handshake = guard.readHandshake(handshakeFile);
const apiEnv = guard.apiEnvironment(handshake, handshakeFile as string, 3000, process.env);

/** The web server needs to find node and its home, and the API it talks to; it needs no secret and no database. */
const WEB_ENV_NAMES = new Set(['PATH', 'SYSTEMROOT', 'COMSPEC', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'TZ']);
const webEnv: Record<string, string> = { LSC_API_URL: 'http://localhost:3000/api/v1', NEXT_TELEMETRY_DISABLED: '1' };
for (const [name, value] of Object.entries(process.env)) {
  if (value !== undefined && WEB_ENV_NAMES.has(name.toUpperCase())) webEnv[name] = value;
}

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
    { command: 'node ../api/dist/shared/infrastructure/e2e-guard.js', url: 'http://localhost:3000/health', env: apiEnv, reuseExistingServer: false, timeout: 60_000 },
    {
      command: 'npx next start -p 3001',
      url: 'http://localhost:3001/login',
      env: webEnv,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
