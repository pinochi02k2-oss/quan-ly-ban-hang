import { defineConfig } from 'vitest/config';

/**
 * Tests that start a disposable PostgreSQL themselves (ADR-018 D5). No global setup, so nothing else is started
 * or reached. Windows only, with the binaries under .local/pg16; not run by any script or by CI.
 */
export default defineConfig({
  envDir: false,
  test: {
    include: ['test/**/*.harness.ts'],
    testTimeout: 60_000,
    hookTimeout: 300_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
