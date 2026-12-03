import { defineConfig } from 'vitest/config';

/**
 * The same tests as vitest.config.ts, for the mutation run of stryker.config.mjs (ADR-018 S4, review R4) and for nothing
 * else. Two tests cannot run on instrumented code and are left out by name: RP-23 and CT-40, which read the source of role-policy.ts and role-catalog.ts
 * and refuse the word `process`; Stryker's own instrumentation adds it to every file it instruments. Whatever they would
 * kill by itself is therefore not counted as killed in the report, and is read by hand there.
 */
export default defineConfig({
  envDir: false,
  test: {
    include: ['src/**/*.test.ts'],
    testNamePattern: '^(?!.*(RP-23|CT-40))',
    pool: 'forks',
  },
});
