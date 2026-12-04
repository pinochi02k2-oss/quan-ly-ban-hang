import { defineConfig } from 'vitest/config';

/**
 * Only the tests of the arguments, the exit codes and the failure line of the commands (migrate-cli-args.test.ts), for the
 * mutation run of ../../stryker.cli-args.config.mjs (ADR-018 S4, review R4). The CLI-A1..A3 tests start the real commands as
 * child processes, which load the files of the repository and not the instrumented copy, so they are left out by name.
 */
export default defineConfig({
  root: import.meta.dirname,
  envDir: false,
  test: {
    include: ['test/migrate-cli-args.test.ts'],
    testNamePattern: '^(?!.*CLI-A)',
    pool: 'forks',
  },
});
