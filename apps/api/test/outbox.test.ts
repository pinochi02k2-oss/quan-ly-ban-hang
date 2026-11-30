import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgOutbox } from '../src/modules/outbox/infrastructure/pg-outbox';
import { InlineDispatcher, OutboxRelay, type OutboxHandler } from '../src/modules/outbox/infrastructure/outbox-relay';
import { Db } from '../src/shared/infrastructure/db/db';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { testConfig } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { createWorld, type World } from './support/world';

// outbox_claim() takes events of any tenant and topic, so this file has a database no other file writes to.
describe('transactional outbox', () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let db: Db;
  let world: World;
  const outbox = new PgOutbox();

  const statusOf = async (ids: string[]) =>
    (await admin.query<{ id: string; status: string; attempts: number }>('SELECT id, status, attempts FROM outbox_events WHERE id = ANY($1)', [ids])).rows;
  const drain = async (relay: OutboxRelay) => {
    for (let i = 0; i < 50; i++) if ((await relay.runOnce()).claimed === 0) return;
  };

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('outbox');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    db = new Db({ ...testConfig(), DATABASE_URL: isolated.appUrl });
    world = await createWorld(admin, 'obx');
  });
  afterAll(async () => {
    try {
      await db?.onModuleDestroy();
    } finally {
      try {
        await admin?.end();
      } finally {
        await isolated?.drop();
      }
    }
  });

  it('an outbox row is discarded when the domain transaction rolls back', async () => {
    let id = '';
    await expect(
      db.inTenant({ tenantId: world.a.id }, async (tx) => {
        id = await outbox.enqueue(tx, world.a.id, 'test.rollback', { x: 1 });
        throw new Error('domain failure');
      }),
    ).rejects.toThrow('domain failure');
    expect(id).not.toBe('');
    expect(await statusOf([id])).toEqual([]);
  });

  it('two concurrent relays deliver every event exactly once, inside the right tenant context', async () => {
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const tenantId = i % 2 ? world.a.id : world.b.id;
      ids.push(await db.inTenant({ tenantId }, (tx) => outbox.enqueue(tx, tenantId, 'test.deliver', { i })));
    }
    const seen: string[] = [];
    const handler: OutboxHandler = async (event, tx) => {
      const ctx = await queryOne(tx, z.object({ t: z.string().nullable() }), 'SELECT app_current_tenant() AS t');
      if (ctx?.t !== event.tenantId) throw new Error('wrong tenant context');
      seen.push(event.id);
    };
    const mk = () => new OutboxRelay(db, new InlineDispatcher(db, { 'test.deliver': handler }), { batchSize: 4 });
    await Promise.all([drain(mk()), drain(mk())]);

    const ours = seen.filter((id) => ids.includes(id));
    expect(ours.sort()).toEqual([...ids].sort());
    expect(new Set(ours).size).toBe(ours.length);
    expect((await statusOf(ids)).every((r) => r.status === 'done')).toBe(true);
  });

  it('failing events are retried with backoff and dead-lettered after max attempts', async () => {
    const id = await db.inTenant({ tenantId: world.a.id }, (tx) => outbox.enqueue(tx, world.a.id, 'test.fail', {}));
    const relay = new OutboxRelay(
      db,
      new InlineDispatcher(db, { 'test.fail': () => Promise.reject(new Error('carrier down')) }, { maxAttempts: 2, backoffSeconds: 0 }),
    );
    await relay.runOnce();
    expect(await statusOf([id])).toEqual([{ id, status: 'pending', attempts: 1 }]);
    await drain(relay);
    expect(await statusOf([id])).toEqual([{ id, status: 'dead', attempts: 2 }]);
    const err = (await admin.query<{ last_error: string }>('SELECT last_error FROM outbox_events WHERE id = $1', [id])).rows[0]?.last_error;
    expect(err).toBe('carrier down');
  });
});
