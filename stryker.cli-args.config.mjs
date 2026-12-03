// Mutation testing of the arguments and exit codes of the migration commands (ADR-018 S4, review R4, Tier 1). Stryker only
// mutates files inside the directory it runs from, and packages/db/src/cli/args.ts is covered by a test of apps/api, so this
// one runs from the root of the repository, with the test configuration of the API. Stryker 10.1.1, nothing added. Run:
//   npx stryker run stryker.cli-args.config.mjs
// Diagnostic, not a gate. All mutators stay on. The stryker.config.mjs of apps/api (the financial calculator) is not touched.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',
  vitest: { configFile: 'apps/api/vitest.cli-args.config.ts' },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['packages/db/src/cli/args.ts'],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: { fileName: 'reports/mutation/cli-args-mutation.json' },
  concurrency: 4,
  timeoutMS: 30_000,
  timeoutFactor: 2,
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
};
