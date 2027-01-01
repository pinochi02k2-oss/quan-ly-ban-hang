import { randomBytes } from 'node:crypto';
import type { Worker } from 'bullmq';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { OutboxHandlers } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { BullmqDispatcher, dlqName, redisConnection, startEventWorker, type QueueName, type QueueSettings } from '../src/modules/outbox/infrastructure/bullmq';
import { OutboxStore } from '../src/modules/outbox/infrastructure/outbox-store';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { Db } from '../src/shared/infrastructure/db/db';
import { execute } from '../src/shared/infrastructure/db/sql';
import { buildHandlers } from '../src/worker-handlers';
import { routeOf, startQueueWorkers } from '../src/worker-queues';
import { BOTH_SUBMITTED, carrierShop, claimEvent } from './support/carrier-shop';
import { createHarness, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs } from './support/worker-logs';
import { createWorld, type World } from './support/world';

/**
 * WRK-12, 13 and 34 (ADR-022 WO-3, 11.H.4): routes with a real Redis (TEST_REDIS_URL, set in CI), the worker's own start
 * function, handler table and pool. Without Redis the suite is reported as skipped, never as passed.
 */
const REDIS = process.env.TEST_REDIS_URL;
const LOOKUPS = 'carrier.lookups_due';

async function waitFor(what: string, cond: () => Promise<boolean> | boolean, timeoutMs = 20_000): Promise<void> {
  for (const end = Date.now() + timeoutMs; !(await cond()); ) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe.skipIf(!REDIS)('queue routes with BullMQ', { timeout: 90_000 }, () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let db: Db;
  let world: World;
  let shop: Awaited<ReturnType<typeof carrierShop>>;
  let handlers: OutboxHandlers;
  let settings: QueueSettings;
  let logs: Awaited<ReturnType<typeof captureJobLogs>>;
  const workers: Worker[] = [];
  const dispatchers: BullmqDispatcher[] = [];

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('routes');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'rte');
    h = await createHarness({ databaseUrl: isolated.appUrl, databasePoolMax: 14 });
    db = h.app.get(Db);
    handlers = buildHandlers(h.app);
    shop = await carrierShop(h, admin, world);
  });
  afterEach(async () => {
    await Promise.all(workers.splice(0).map((w) => w.close()));
    await Promise.all(dispatchers.splice(0).map((d) => d.close()));
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
    await isolated?.drop();
  });

  const fresh = async (over: Partial<QueueSettings> = {}) => {
    logs = await captureJobLogs();
    settings = { connection: redisConnection(REDIS!), prefix: `lsc-test-${randomBytes(4).toString('hex')}`, log: logs.log, ...over };
  };
  const dispatcher = (to: (topic: string) => QueueName | undefined = routeOf) => {
    const d = new BullmqDispatcher(settings, db, to);
    dispatchers.push(d);
    return d;
  };
  const startAll = (table: OutboxHandlers = handlers) => workers.push(...startQueueWorkers(db, table, settings));
  const one = (queue: QueueName, table: OutboxHandlers) => {
    const w = startEventWorker(queue, db, table, settings);
    workers.push(w);
    return w;
  };
  const claim = (id: string) => claimEvent(admin, id);
  const newEvent = async (topic: string) => (await admin.query<{ id: string }>("INSERT INTO outbox_events (tenant_id, topic, payload) VALUES ($1, $2, '{}') RETURNING id", [world.a.id, topic])).rows[0]!.id;
  const status = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM outbox_events WHERE id = $1', [id])).rows[0]!.status;
  const linesOf = (id: string, event: string) => logs.lines(event).filter((l) => l.eventId === id);

  /** The carrier has the order, the answer was lost, and the lookup is due by the clock of the application. */
  const lostAnswer = async () => {
    h.clock.t = Math.max(h.clock.t, Date.now());
    const s = await shop.approved();
    expect((await shop.post(`/shipping-accounts/${shop.account.id}/simulator/faults`, { faults: ['TIMEOUT_AFTER_CREATE'] })).status).toBeLessThan(300);
    const r = await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: s.paid.id, shippingAccountId: shop.account.id });
    expect(r).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    await admin.query("UPDATE carrier_batch_results SET next_lookup_at = now() - interval '1 minute' WHERE approval_item_id = $1", [s.paid.id]);
    return async () => (await admin.query<{ status: string }>('SELECT status FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.status;
  };

  it('WRK-12 lookups sent to a wrong queue are still handled there: the UNKNOWN row is looked up', async () => {
    await fresh();
    const row = await lostAnswer();
    const before = shop.sim.calls.lookup;
    startAll();
    const id = await newEvent(LOOKUPS);
    await dispatcher(() => 'excel').dispatch(await claim(id));
    await waitFor('the lookup in the wrong queue', async () => (await status(id)) === 'done');
    expect([await row(), shop.sim.calls.lookup - before]).toEqual(['SUCCEEDED', 1]);
    await waitFor('its log line', () => linesOf(id, 'job.completed').length === 1);
    expect(linesOf(id, 'job.completed')[0]).toMatchObject({ topic: LOOKUPS, queue: 'excel' });
  });

  it('WRK-12 with the queue events full of slow jobs a lookup on its own queue still runs; on events it has to wait', async () => {
    await fresh();
    let started = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = async () => {
      started++;
      await gate;
    };
    try {
      startAll({ ...handlers, 'test.slow': slow });
      const toEvents = dispatcher(() => 'events');
      const jobs = await Promise.all(Array.from({ length: 10 }, () => newEvent('test.slow')));
      for (const id of jobs) await toEvents.dispatch(await claim(id));
      await waitFor('five slow jobs', () => started === 5);

      const row = await lostAnswer();
      const own = await newEvent(LOOKUPS);
      await dispatcher().dispatch(await claim(own));
      await waitFor('the lookup beside the slow jobs', async () => (await status(own)) === 'done');
      expect(await row()).toBe('SUCCEEDED');
      await waitFor('its log line', () => linesOf(own, 'job.completed').length === 1);
      expect(linesOf(own, 'job.completed')[0]).toMatchObject({ queue: 'reconciliation' });
      expect(started).toBe(5);

      // The control: on `events` it stands behind the slow jobs.
      const behind = await newEvent(LOOKUPS);
      await toEvents.dispatch(await claim(behind));
      await new Promise((r) => setTimeout(r, 3_000));
      expect(await status(behind)).toBe('processing');
      release();
      await waitFor('the lookup behind the slow jobs', async () => (await status(behind)) === 'done');
      await waitFor('the slow jobs', async () => (await Promise.all(jobs.map(status))).every((s) => s === 'done'));
    } finally {
      release();
    }
  });

  it('WRK-13 one carrier.submit_item in two queues at once: one order at the carrier, the round ends once, the version is SUBMITTED', async () => {
    await fresh(); // the worker's own tries and waits: 2 s before the second try
    const round = await shop.dispatched();
    startAll();
    const right = dispatcher();
    await right.dispatch(await claim(round.events[0]));
    await waitFor('the other item', async () => (await status(round.events[0])) === 'done');

    const before = shop.sim.calls.create;
    const held = shop.holdCreate();
    let atCarrier = false;
    void held.waiting.then(() => (atCarrier = true));
    const id = round.events[1];
    try {
      const event = await claim(id);
      await Promise.all([right.dispatch(event), dispatcher(() => 'events').dispatch(event)]);
      await waitFor('the first job to reach the carrier', () => atCarrier);
      await waitFor('the second job to be turned away', () => linesOf(id, 'job.retry').length >= 1);
    } finally {
      held.release();
      held.restore();
    }
    await waitFor('both jobs to end', () => linesOf(id, 'job.completed').length === 2);
    expect(linesOf(id, 'job.completed').map((l) => l.queue).sort()).toEqual(['carrier-submit', 'events']);
    expect(linesOf(id, 'job.dead')).toEqual([]);
    expect(shop.sim.calls.create - before).toBe(1);
    expect(await status(id)).toBe('done');
    expect(await shop.outcome(round)).toEqual(BOTH_SUBMITTED);
  });

  describe('WRK-34 after a route change', () => {
    const TOPIC = 'test.moved';

    it('a job that waits in the old queue is finished there', async () => {
      await fresh();
      const id = await newEvent(TOPIC);
      await dispatcher(() => 'excel').dispatch(await claim(id));
      let runs = 0;
      startAll({ ...handlers, [TOPIC]: () => Promise.resolve(void runs++) });
      await waitFor('the old job', async () => (await status(id)) === 'done');
      expect(runs).toBe(1);
    });

    it('a dead event of the old queue is replayed through the new one; the old job stays as it is', async () => {
      await fresh({ attempts: 1 });
      const id = await newEvent(TOPIC);
      const old = dispatcher(() => 'excel');
      const failing = one('excel', { [TOPIC]: () => Promise.reject(new Error('x')) });
      await old.dispatch(await claim(id));
      await waitFor('the dead event', async () => (await status(id)) === 'dead' && !!(await old.queue(dlqName('excel')).getJob(id)));
      await failing.close();

      await db.inTenant({ tenantId: world.a.id }, (t) => execute(t, 'SELECT outbox_replay($1)', [id]));
      expect(await status(id)).toBe('pending');
      startAll({ ...handlers, [TOPIC]: () => Promise.resolve() });
      const now = dispatcher(() => 'events');
      await now.dispatch(await claim(id));
      await waitFor('the replay', async () => (await status(id)) === 'done');
      expect(await now.queue('events').getJob(`${id}-r1`)).toBeDefined();
      expect(await (await old.queue('excel').getJob(id))!.getState()).toBe('failed');
    });

    it('a job that failed for good in the old queue while its row stayed processing: the event gets a new job and does not stay stuck', async () => {
      await fresh({ attempts: 1 });
      const id = await newEvent(TOPIC);
      const old = dispatcher(() => 'excel');
      // The process stops between the failure and the update of the row.
      const dead = vi.spyOn(OutboxStore.prototype, 'dead').mockRejectedValueOnce(new Error('process gone'));
      try {
        const failing = one('excel', { [TOPIC]: () => Promise.reject(new Error('x')) });
        await old.dispatch(await claim(id));
        await waitFor('the lost update', () => logs.lines('worker.error').length === 1);
        await failing.close();
      } finally {
        dead.mockRestore();
      }
      expect(await status(id)).toBe('processing');
      startAll({ ...handlers, [TOPIC]: () => Promise.resolve() });
      await dispatcher(() => 'events').dispatch(await claim(id)); // as the relay does once the lease has ended
      await waitFor('the new job', async () => (await status(id)) === 'done');
      await waitFor('its log line', () => linesOf(id, 'job.completed').length === 1);
      expect(linesOf(id, 'job.completed')[0]).toMatchObject({ queue: 'events' });
    });
  });
});
