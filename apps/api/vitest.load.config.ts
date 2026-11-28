import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/** NFR load tests (Phase 10.2): their own CI job, never part of `npm test`. */
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: ['./test/support/global-setup.ts'],
    include: ['test/load/**/*.load.ts'],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    pool: 'forks',
    fileParallelism: false,
  },
});
