import { defineConfig } from 'vitest/config';

/**
 * The tests of this package that need no database (ADR-018 S4.1, S4.2A): pure functions and a fake client. No global
 * setup, no disposable PostgreSQL, no connection. Tests that need a server are API harnesses (apps/api/test/*.harness.ts,
 * vitest.harness.config.ts) and are not found from here: only files of this package's own src are included.
 */
export default defineConfig({
  envDir: false,
  test: {
    include: ['src/**/*.test.ts'],
    pool: 'forks',
  },
});
