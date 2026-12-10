import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // SWC instead of esbuild: NestJS dependency injection needs emitted decorator metadata.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: ['./test/support/global-setup.ts'],
    // No execution barrier since 0040 was released for disposable databases (founder decision of 2026-12-10, ADR-018);
    // test/support/held-barrier-setup.ts is kept for the manual harness suite only.
    include: ['test/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 120_000,
    pool: 'forks',
  },
});
