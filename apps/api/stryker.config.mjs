// Mutation testing of the financial core (IMPLEMENTATION_PLAN Phase 6 gate: score ≥ 90 %).
// Runs in CI (job "mutation"); every surviving mutant is a COD rule the tests would not notice breaking.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.financial.config.ts' },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['src/modules/payments/domain/order-financial-calculator.ts'],
  coverageAnalysis: 'perTest',
  thresholds: { high: 95, low: 90, break: 90 },
  reporters: ['clear-text', 'progress', 'json', 'html'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  htmlReporter: { fileName: 'reports/mutation/mutation.html' },
  concurrency: 4,
  timeoutMS: 60_000,
  tempDirName: '.stryker-tmp',
};
