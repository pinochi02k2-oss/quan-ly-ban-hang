import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * The API tests on the Docker provider (ADR-018 D5.3, S7b), on any machine with the pinned image and a Docker
 * engine. Same tests and same barrier as vitest.config.ts; only the global setup differs (global-setup-docker.ts),
 * so the server is the container of docker-provider.ts and not the Windows server.
 *
 *   vitest run --config vitest.docker.config.ts               every test of `npm test`
 *   vitest run --config vitest.docker.config.ts --mode load   only BKP-01, the restore drill, which runs pg_dump in the
 *                                                             container; it runs alone, because it compares the
 *                                                             database with its restored copy
 *
 * Run by hand; no script or CI job calls it.
 */
export default defineConfig(({ mode }) => {
  const restoreDrill = mode === 'load';
  return {
    plugins: [swc.vite({ module: { type: 'es6' } })],
    test: {
      globalSetup: ['./test/support/global-setup-docker.ts'],
      // The execution barrier of the held migration, in every worker (ADR-018 D1.5, D8.2).
      setupFiles: ['./test/support/held-barrier-setup.ts'],
      include: restoreDrill ? ['test/load/backup.load.ts'] : ['test/**/*.test.ts'],
      testTimeout: restoreDrill ? 600_000 : 30_000,
      hookTimeout: 120_000,
      pool: 'forks' as const,
      fileParallelism: !restoreDrill,
    },
  };
});
