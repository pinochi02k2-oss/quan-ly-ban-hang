import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Checked here because the config is evaluated before globalSetup: with TEST_DATABASE_ADMIN_URL set, globalSetup
// would create a database on that server and migrate would change the lsc_app password of the whole cluster.
if (process.env.TEST_DATABASE_ADMIN_URL) {
  throw new Error('STOP: unset TEST_DATABASE_ADMIN_URL; the concurrency tests run only on the harness embedded PostgreSQL');
}

/**
 * Phase 11 concurrency reproductions (`test/concurrency/*.repro.ts`): they assert today's defects, so they
 * are never part of `npm test`. Run with `npm run test:concurrency`. `*.probe.ts` files are exploratory and
 * are not run by any script. They use only the embedded PostgreSQL (TEST_DATABASE_ADMIN_URL must be unset).
 */
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: ['./test/support/global-setup.ts'],
    include: ['test/concurrency/**/*.repro.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
