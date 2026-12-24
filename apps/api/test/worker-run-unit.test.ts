import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppModule } from '../src/app.module';
import * as relay from '../src/modules/outbox/infrastructure/outbox-relay';
import { buildHandlers } from '../src/worker-handlers';
import * as health from '../src/worker-health';
import * as queues from '../src/worker-queues';
import { runWorker } from '../src/worker-run';
import * as schedule from '../src/worker-schedule';
import { within } from './support/connection-barrier';

vi.mock('../src/worker-handlers', { spy: true });
vi.mock('../src/worker-health', { spy: true });
vi.mock('../src/worker-schedule', { spy: true });
vi.mock('../src/worker-queues', { spy: true });
vi.mock('../src/modules/outbox/infrastructure/outbox-relay', { spy: true });

/**
 * WRK-10 and WRK-11: the worker process itself makes the checks, and before it starts anything (ADR-022 WO-3, 11.H.4). It runs
 * here with addresses where nothing listens. The CI workflow may hold no database URL (CIH-01), so this is a test and no smoke step.
 */
describe('the start of the worker', { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('LOG_LEVEL', 'silent');
    vi.stubEnv('DATABASE_URL', 'postgres://nobody@127.0.0.1:1/none');
    vi.stubEnv('CARRIER_LOOKUP_SCHEDULE', 'on');
    vi.stubEnv('WORKER_DATABASE_POOL_MAX', '14');
    for (const name of ['JWT_SECRET', 'TOTP_ENCRYPTION_KEY', 'PII_ENCRYPTION_KEY', 'PII_HMAC_KEY', 'CREDENTIAL_ENCRYPTION_KEY']) vi.stubEnv(name, randomBytes(32).toString('base64'));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.mocked(AppModule.register).mockRestore();
  });

  const nothingStarted = () => {
    for (const start of [health.startHealthReports, schedule.startLookupSchedule, queues.startQueueWorkers, relay.relayTurn]) expect(start).not.toHaveBeenCalled();
  };
  /** The error of the start; a worker that starts would run for ever, so that it does not end is an error here too. */
  const refusal = async () => {
    let message = 'the worker started';
    await within(20_000, runWorker().catch((err: unknown) => void (message = err instanceof Error ? err.message : String(err))));
    return message;
  };

  it.each([
    ['without Redis', undefined],
    ['with Redis', 'redis://127.0.0.1:1'],
  ])('%s: a pool that is too small and a handler without a route each refuse the start, and nothing has started', async (_name, redis) => {
    const register = vi.spyOn(AppModule, 'register');
    vi.stubEnv('REDIS_URL', redis);
    vi.stubEnv('WORKER_DATABASE_POOL_MAX', '13');
    expect(await refusal()).toBe('12 jobs at once and 2 spare connections need a pool of 14; WORKER_DATABASE_POOL_MAX is 13');
    nothingStarted();

    vi.stubEnv('WORKER_DATABASE_POOL_MAX', '14');
    const actual = await vi.importActual<typeof import('../src/worker-handlers')>('../src/worker-handlers');
    vi.mocked(buildHandlers).mockImplementationOnce((app) => ({ ...actual.buildHandlers(app), 'test.new': () => Promise.resolve() }));
    expect(await refusal()).toBe('Invalid queue routes: no route: test.new');
    nothingStarted();
    expect(register.mock.calls.map(([, options]) => options)).toEqual([{ databasePoolMax: 13 }, { databasePoolMax: 14 }]);
  });
});
