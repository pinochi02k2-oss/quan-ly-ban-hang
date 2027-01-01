import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/**
 * Tests that need no database (ADR-018 G3). No global setup, so no PostgreSQL is started or reached. Only the
 * files listed here run; a new one is added on purpose, after checking that it opens no connection.
 */
export default defineConfig({
  envDir: false,
  // As in vitest.config.ts: a test that loads controllers needs their decorators.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: [
      'test/bootstrap-tenant-args.test.ts',
      'test/cancellation-rules-unit.test.ts',
      'test/change-request-rules-unit.test.ts',
      'test/ci-hygiene.test.ts',
      'test/disposable-identity.test.ts',
      'test/disposable-policy.test.ts',
      'test/e2e-env-contract.test.ts',
      'test/e2e-guard.test.ts',
      'test/evidence-unit.test.ts',
      'test/held-barrier-child.test.ts',
      'test/idempotency-params-unit.test.ts',
      'test/job-schedules-unit.test.ts',
      'test/leftovers.test.ts',
      'test/migrate-cli-args.test.ts',
      'test/migration-held.test.ts',
      'test/migration-held-floor.test.ts',
      'test/migration-hygiene.test.ts',
      'test/migration-0056.test.ts',
      'test/migration-plan.test.ts',
      'test/request-log.test.ts',
      'test/review-candidates-unit.test.ts',
      'test/review-suggestion-unit.test.ts',
      'test/simulated-import-unit.test.ts',
      'test/simulator-rule-unit.test.ts',
      'test/statement-matching-unit.test.ts',
      'test/temp-shadowing.test.ts',
      'test/trace-unit.test.ts',
      'test/visitor-limits-unit.test.ts',
      'test/worker-logs-unit.test.ts',
      'test/worker-operations-unit.test.ts',
      'test/worker-queues-unit.test.ts',
      'test/worker-run-unit.test.ts',
    ],
    pool: 'forks',
  },
});
