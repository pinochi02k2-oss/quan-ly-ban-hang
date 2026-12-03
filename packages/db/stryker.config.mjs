// Mutation testing of the role policy, provisioning and SCRAM code of packages/db (ADR-018 S4, review R4, Tier 1).
// Stryker 10.1.1 as already installed (apps/api devDependencies); nothing is added. Run from this directory:
//   npx stryker run stryker.config.mjs
// The tests are the ones of vitest.config.ts (no database) minus RP-23 and CT-40, which read their own source (vitest.mutation.config.ts). No threshold is a gate: the score is diagnostic, and the
// survivors are triaged by hand (docs/TEST_STRATEGY.md). Every mutator stays on, StringLiteral included: the labels of
// SCRAM ('Client Key', 'Server Key'), the SQL identifiers and the savepoint names are what the string mutants are for.
// There is no type checker (no @stryker-mutator/typescript-checker is installed), so a mutant that does not compile is
// not recognised as such: it is reported as a runtime error, or it survives, and is read by hand.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'npm',
  testRunner: 'vitest',
  vitest: { configFile: 'vitest.mutation.config.ts' },
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: ['src/provision.ts', 'src/scram.ts', 'src/role-refusal.ts', 'src/role-policy.ts', 'src/role-catalog.ts'],
  coverageAnalysis: 'perTest',
  reporters: ['clear-text', 'progress', 'json'],
  jsonReporter: { fileName: 'reports/mutation/db-mutation.json' },
  concurrency: 4,
  timeoutMS: 30_000,
  timeoutFactor: 2,
  tempDirName: '.stryker-tmp',
  cleanTempDir: true,
};
