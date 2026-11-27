import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/db/db.service';
import { OutboxService } from '../src/outbox/outbox.service';
import { OutboxRelay, type OutboxHandler } from '../src/outbox/relay';
import { adminPool, testConfig } from './support/harness';
import { createWorld, type World } from './support/world';

describe('transactional outbox', () => {
  let admin: pg.Pool;
  let db: Db;
  let world: World;
  const outbox = new OutboxService();
  // Other test files enqueue this topic; acknowledge it so their rows don't interfere.
  const passthrough: Record<string, OutboxHandler> = { 'membership.roles_changed': async () => {} };

  const statusOf = async (ids: string[]) =>
    (await admin.query<{ id: string; status: string; attempts: number }>('SELECT id, status, attempts FROM outbox WHERE id = ANY($1)', [ids])).rows;
  const drain = async (relay: OutboxRelay) => {
    for (let i = 0; i < 50; i++) if ((await relay.runOnce()).claimed === 0) return;
  };

  beforeAll(async () => {
    admin = adminPool();
    db = new Db(testConfig());
    world = await createWorld(admin, 'obx');
  });
  afterAll(async () => {
    await db?.onModuleDestroy();
    await admin?.end();
  });

  it('an outbox row is discarded when the domain transaction rolls back', async () => {
    let id = '';
    await expect(
      db.withTenant({ tenantId: world.a.id }, async (tx) => {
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
      ids.push(await db.withTenant({ tenantId }, (tx) => outbox.enqueue(tx, tenantId, 'test.deliver', { i })));
    }
    const seen: string[] = [];
    const handler: OutboxHandler = async (event, tx) => {
      const ctx = (await tx.query('SELECT app_current_tenant() AS t')).rows[0].t;
      if (ctx !== event.tenantId) throw new Error('wrong tenant context');
      seen.push(event.id);
    };
    const mk = () => new OutboxRelay(db, { ...passthrough, 'test.deliver': handler }, { batchSize: 4 });
    await Promise.all([drain(mk()), drain(mk())]);

    const ours = seen.filter((id) => ids.includes(id));
    expect(ours.sort()).toEqual([...ids].sort());
    expect(new Set(ours).size).toBe(ours.length);
    expect((await statusOf(ids)).every((r) => r.status === 'done')).toBe(true);
  });

  it('failing events are retried with backoff and dead-lettered after max attempts', async () => {
    const id = await db.withTenant({ tenantId: world.a.id }, (tx) => outbox.enqueue(tx, world.a.id, 'test.fail', {}));
    const relay = new OutboxRelay(db, { ...passthrough, 'test.fail': async () => { throw new Error('carrier down'); } }, { maxAttempts: 2, backoffSeconds: 0 });
    await relay.runOnce();
    expect(await statusOf([id])).toEqual([{ id, status: 'pending', attempts: 1 }]);
    await drain(relay);
    expect(await statusOf([id])).toEqual([{ id, status: 'dead', attempts: 2 }]);
    const err = (await admin.query('SELECT last_error FROM outbox WHERE id = $1', [id])).rows[0].last_error;
    expect(err).toBe('carrier down');
  });
});
