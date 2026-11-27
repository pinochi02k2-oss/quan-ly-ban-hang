import { defineConfig } from 'vitest/config';

/**
 * Pure financial tests only (no database, no Nest): the calculator and its property tests.
 * Used by Stryker (stryker.config.mjs). The main config still runs these at 10,000 runs each.
 */
export default defineConfig({
  test: {
    include: ['test/financial.test.ts', 'test/financial-spec.test.ts'],
    testTimeout: 120_000,
    pool: 'forks',
  },
});
