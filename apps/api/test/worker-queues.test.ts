import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { BullmqDispatcher } from '../src/modules/outbox/infrastructure/bullmq';
import { InlineDispatcher, OutboxRelay } from '../src/modules/outbox/infrastructure/outbox-relay';
import { OutboxStore } from '../src/modules/outbox/infrastructure/outbox-store';
import { PgOutboxOperations } from '../src/modules/outbox/infrastructure/pg-outbox-operations';
import { ProcessDispatchItem, RetryLaterError } from '../src/modules/shipping/application/dispatch';
import { ReadWorkerHealth, ScheduleDueLookups } from '../src/modules/worker-operations/application/use-cases';
import { Db } from '../src/shared/infrastructure/db/db';
import { execute } from '../src/shared/infrastructure/db/sql';
import { routeOf } from '../src/worker-queues';
import { BOTH_SUBMITTED, carrierShop } from './support/carrier-shop';
import { within } from './support/connection-barrier';
import { createHarness, testConfig, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs, expectFields } from './support/worker-logs';
import { createWorld, type World } from './support/world';

/** The rows of 11.H.4 (ADR-022 WO-3) that need PostgreSQL but no Redis. A database of its own: the relay takes the events of any shop. */
describe('queue routes and the connection budget', { timeout: 60_000 }, () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let world: World;

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('queues');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'wqu');
    h = await createHarness({ databaseUrl: isolated.appUrl });
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
    await isolated?.drop();
  });
  beforeEach(async () => {
    await admin.query("UPDATE outbox_events SET status = 'done' WHERE status <> 'done'");
  });

  const newEvent = async (topic: string, status: 'pending' | 'processing' = 'pending') => {
    const id = randomUUID();
    await admin.query("INSERT INTO outbox_events (id, tenant_id, topic, payload, status, locked_until) VALUES ($1, $2, $3, '{}', $4, CASE WHEN $4 = 'processing' THEN now() + interval '10 min' END)", [id, world.a.id, topic, status]);
    return id;
  };

  it('WRK-10 the application takes the pool size it is given; without one it keeps 10', async () => {
    expect(h.app.get(Db).pool.options.max).toBe(10);
    const worker = await createHarness({ databaseUrl: isolated!.appUrl, databasePoolMax: 14 });
    try {
      expect(worker.app.get(Db).pool.options.max).toBe(14);
    } finally {
      await worker.close();
    }
  });

  it('WRK-11 a topic without a route goes back to pending, with one clean line and without Redis; after eight tries it is dead', async () => {
    const logs = await captureJobLogs();
    const db = h.app.get(Db);
    const dispatcher = new BullmqDispatcher({ connection: { host: '127.0.0.1', port: 1 }, log: logs.log }, db, routeOf);
    const queue = vi.spyOn(dispatcher, 'queue');
    const relay = new OutboxRelay(db, dispatcher, { log: logs.log });
    const id = await newEvent('test.unknown');
    const row = async () => (await admin.query('SELECT status, attempts, last_error, available_at > now() AS later FROM outbox_events WHERE id = $1', [id])).rows[0] as unknown;

    expect(await relay.runOnce()).toEqual({ claimed: 1, dispatched: 0, failed: 1 });
    expect(await row()).toEqual({ status: 'pending', attempts: 1, last_error: '[Error:NO_ROUTE] no route for topic test.unknown', later: true });
    expect(logs.lines()).toHaveLength(1);
    expectFields(logs.lines()[0], ['event', 'topic', 'eventId', 'tenantId', 'traceId', 'errorClass', 'errorCode']);
    expect(logs.lines()[0]).toMatchObject({ event: 'relay.error', topic: 'test.unknown', eventId: id, errorCode: 'NO_ROUTE' });

    for (let attempt = 2; attempt <= 8; attempt++) {
      expect(await row(), `before attempt ${attempt}`).toMatchObject({ status: 'pending' });
      await admin.query("UPDATE outbox_events SET available_at = now() - interval '1 second' WHERE id = $1", [id]);
      await relay.runOnce();
    }
    expect(await row()).toMatchObject({ status: 'dead', attempts: 8 });
    expect(queue).not.toHaveBeenCalled();
  });

  describe('WRK-13 one carrier.submit_item handled twice at once', () => {
    let shop: Awaited<ReturnType<typeof carrierShop>>;
    beforeAll(async () => {
      shop = await carrierShop(h, admin, world);
    });
    const start = async () => {
      const round = await shop.dispatched();
      const items = await Promise.all(round.events.map(async (id) => (await admin.query<{ item: string }>("SELECT payload->>'dispatchItemId' AS item FROM outbox_events WHERE id = $1", [id])).rows[0]!.item));
      const handle = (item: string) => h.app.get(ProcessDispatchItem).execute(world.a.id, item);
      // The other item is finished first, so that the doubled one ends the round.
      expect((await handle(items[0]!)).outcome).toBe('SUCCEEDED');
      return { round, run: () => handle(items[1]!), before: shop.sim.calls.create };
    };

    it('the second comes while the first is at the carrier: it tries later, and there is one order and one end of the round', async () => {
      const { round, run, before } = await start();
      const held = shop.holdCreate();
      try {
        const first = run();
        await Promise.race([held.waiting, first]); // an error of the first run shows here, not as a timeout
        const second = await run().catch((err: unknown) => err);
        expect(second).toBeInstanceOf(RetryLaterError);
        expect((second as RetryLaterError).outcome).toBe('IN_PROGRESS');
        held.release();
        expect(await first).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: true });
      } finally {
        held.release();
        held.restore();
      }
      expect(await run()).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: false }); // the retry of the second
      expect(shop.sim.calls.create - before).toBe(1);
      expect(await shop.outcome(round)).toEqual(BOTH_SUBMITTED);
    });

    it('both start at the same moment: still one order, and a retry settles whatever the loser met', async () => {
      const { round, run, before } = await start();
      const both = await Promise.allSettled([run(), run()]);
      expect(both.some((r) => r.status === 'fulfilled'), JSON.stringify(both)).toBe(true);
      expect(await run()).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: false });
      expect(shop.sim.calls.create - before).toBe(1);
      expect(await shop.outcome(round)).toEqual(BOTH_SUBMITTED);
    });
  });

  it('WRK-35 while every job holds its connection, the relay, the health report, the schedule and five dead jobs finish on the two spare ones; with none spare they wait', async () => {
    const db = new Db({ ...testConfig(), DATABASE_URL: isolated!.appUrl }, 14);
    const store = new OutboxStore(db);
    const operations = new PgOutboxOperations();
    const handled: string[] = [];
    const relay = new OutboxRelay(db, new InlineDispatcher(db, { 'test.budget': (e) => Promise.resolve(void handled.push(e.id)) }));
    const holdConnections = async (count: number) => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const jobs: Promise<void>[] = [];
      await Promise.all(
        Array.from({ length: count }, () =>
          new Promise<void>((holding, failed) => {
            const job = db.withoutTenant(async (t) => {
              await execute(t, 'SELECT 1');
              holding();
              await gate;
            });
            job.catch(failed);
            jobs.push(job);
          }),
        ),
      );
      return { release, ended: () => Promise.all(jobs) };
    };
    const everythingElse = async () => {
      const waiting = await newEvent('test.budget');
      const failed = await Promise.all(Array.from({ length: 5 }, () => newEvent('test.budget', 'processing')));
      const work = Promise.all([
        relay.runOnce(),
        new ReadWorkerHealth(db, operations).execute(),
        new ScheduleDueLookups(db, operations).execute(),
        ...failed.map((id) => store.dead(id, new Error('x'), 0)),
      ]);
      const status = async () => (await admin.query<{ status: string }>('SELECT status FROM outbox_events WHERE id = ANY($1) ORDER BY status', [[waiting, ...failed]])).rows.map((r) => r.status);
      return { work, status };
    };
    const FINISHED = ['dead', 'dead', 'dead', 'dead', 'dead', 'done'];
    try {
      // Thirteen as well: with a single free connection, anything that took a second one while holding the first would hang.
      for (const count of [12, 13]) {
        const held = await holdConnections(count);
        try {
          const rest = await everythingElse();
          expect(await within(15_000, rest.work), `${count} held`).toBe('done');
          expect(await rest.status()).toEqual(FINISHED);
        } finally {
          held.release();
        }
        await held.ended();
      }

      // The control: with all fourteen taken nothing moves, and nothing is lost.
      const all = await holdConnections(14);
      let rest: Awaited<ReturnType<typeof everythingElse>>;
      try {
        rest = await everythingElse();
        expect(await within(1_000, rest.work)).toBe('timeout');
        expect(db.pool.waitingCount).toBe(8);
      } finally {
        all.release();
      }
      await all.ended();
      expect(await within(15_000, rest.work)).toBe('done');
      expect(await rest.status()).toEqual(FINISHED);
      expect(handled).toHaveLength(3);
    } finally {
      await within(5_000, db.onModuleDestroy()); // after a failure the pool may never empty, which would hide the reason
    }
  });
});
