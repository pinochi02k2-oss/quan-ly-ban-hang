import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateBatchForRun, MarkStaleVersions } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { approveAll, approvedScenario, pendingScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld } from './support/world';

/**
 * ADR-016 §6, DL-1 and DL-2: the recheck of export versions took the shop's audit lock, which is held to the commit, and then
 * waited for an order or for the next batch, while whoever held that order or batch waited for the audit lock.
 */
describe('the locks of a new export version (EXP-15…EXP-18)', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** A shop of its own for each test: `{ all: true }` looks at every batch of the shop. */
  const newShop = async () => {
    const { a } = await createWorld(admin, 'svl');
    await admin.query("INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) SELECT $1, $2, id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [a.id, a.staff.membershipId]);
    const token = async (m: Parameters<typeof login>[1]) => (await login(h, m, a.slug)).accessToken;
    const [owner, staff] = [await token(a.owner), await token(a.staff)];
    const socialAccountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    const actor = { tenantId: a.id, userId: null };
    return {
      p: { tenantId: a.id, owner, staff, socialAccountId },
      actor,
      admin: () => token(a.admin),
      recheck: (scope: Parameters<MarkStaleVersions['execute']>[1]) => outcome(h.app.get(MarkStaleVersions).execute(actor, scope, 'order changed')),
      /** An edit through the API: it locks the order, refreshes its payment summary, then writes its audit record. */
      note: async (orderId: string, notes: string) => {
        const { version } = (await h.http().get(`/orders/${orderId}`).set(bearer(owner))).body as { version: number };
        return h.http().patch(`/orders/${orderId}`).set(bearer(owner)).set('If-Match', `"${version}"`).send({ notes });
      },
    };
  };
  /** The result, or the database's error: a deadlock shows as "40P01 deadlock detected". */
  const outcome = <T>(p: Promise<T>): Promise<T | string> => p.catch((e: { code?: string; message: string }) => `${e.code} ${e.message}`);

  /** Runs `during` while another transaction holds what `lock` selects, then commits that transaction. */
  const holding = async (lock: string, id: string, during: (holder: number, tx: pg.PoolClient) => Promise<void>) => {
    const tx = await admin.connect();
    try {
      await tx.query('BEGIN');
      expect((await tx.query(`${lock} = $1 FOR UPDATE`, [id])).rowCount).toBe(1);
      await during((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid, tx);
      await tx.query('COMMIT');
    } finally {
      await tx.query('ROLLBACK').catch(() => undefined);
      tx.release();
    }
  };
  /** The backend that waits for a lock of backend `pid`. */
  const waitsFor = async (pid: number): Promise<number> => {
    for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise((r) => setTimeout(r, 10))) {
      const waiter = (await admin.query<{ pid: number }>('SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [pid])).rows[0];
      if (waiter) return waiter.pid;
    }
    throw new Error(`nobody waits for backend ${pid}`);
  };
  /** Advisory locks a backend holds; the only one these transactions know is the audit lock of the shop. */
  const auditLocks = async (pid: number) => (await admin.query("SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND granted", [pid])).rowCount;
  const versions = async (batchId: string) =>
    (await admin.query<{ v: string }>("SELECT version_no || ' ' || status AS v FROM order_export_versions WHERE batch_id = $1 ORDER BY version_no", [batchId])).rows.map((r) => r.v);

  it.each([
    ['an edit', "notes = 'Giao buổi chiều'"],
    ['a cancellation', "status = 'CANCELLED', cancelled_at = now()"],
  ])('EXP-15 a recheck that waits for an order holds no audit lock yet; %s made meanwhile is in the new version, so the recheck after that finds nothing to do', async (_, change) => {
    const shop = await newShop();
    const s = await approvedScenario(h, admin, shop.p);
    expect((await shop.note(s.orders.unpaid, 'Giao buổi sáng')).status).toBe(200);
    let marking!: ReturnType<typeof shop.recheck>;
    await holding('SELECT 1 FROM orders WHERE id', s.orders.deposit, async (holder, tx) => {
      marking = shop.recheck({ orderId: s.orders.unpaid });
      expect(await auditLocks(await waitsFor(holder))).toBe(0);
      await tx.query(`UPDATE orders SET ${change}, version = version + 1 WHERE id = $1`, [s.orders.deposit]);
    });
    expect(await marking).toEqual({ stale: 1, regenerated: 1 });
    expect(await versions(s.batchId)).toEqual(['1 SUPERSEDED', '2 GENERATED']);
    expect(await shop.recheck({ orderId: s.orders.deposit })).toEqual({ stale: 0, regenerated: 0 });
  });

  it.each(['the recheck', 'a regeneration by staff', 'the first version of a batch'])('EXP-16 %s locks the orders by ascending id, not in the order of the list', async (way) => {
    const shop = await newShop();
    const s = await pendingScenario(h, admin, shop.p);
    const [low, middle, high] = Object.values(s.orders).sort() as [string, string, string];
    // The list starts with the oldest order: here the one with the highest id. The table holds them in the same order, and with
    // fresh statistics PostgreSQL reads this small table as it lies, not through the index on the id: no order comes about by chance.
    for (const [i, id] of [high, middle, low].entries()) await admin.query('UPDATE orders SET created_at = now() - make_interval(mins => $2) WHERE id = $1', [id, 3 - i]);
    await admin.query('ANALYZE orders');
    const run = way === 'the first version of a batch' ? await h.app.get(ConsolidateLivestream).execute(shop.actor, s.live, 'MANUAL') : undefined;
    const write = (): Promise<unknown> => {
      if (run) return outcome(h.app.get(CreateBatchForRun).execute(shop.actor, { runId: run.id, livestreamId: s.live }));
      if (way === 'the recheck') return shop.recheck({ orderId: low });
      return h.http().post(`/export-batches/${s.batchId}/regenerate`).set(bearer(shop.p.owner)).then((r) => r.status);
    };
    const free = (id: string) => admin.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE NOWAIT', [id]).then(() => true, (e: { code: string }) => e.code !== '55P03');
    let writing!: Promise<unknown>;
    await holding('SELECT 1 FROM orders WHERE id', middle, async (holder) => {
      writing = write();
      await waitsFor(holder);
      expect({ low: await free(low), high: await free(high) }).toEqual({ low: false, high: true });
    });
    expect(await writing).toEqual(run ? expect.objectContaining({ created: true }) : way === 'the recheck' ? { stale: 1, regenerated: 1 } : 200);
    const listed = await admin.query<{ ids: string[] }>('SELECT order_ids AS ids FROM order_export_versions v JOIN order_export_batches b ON b.current_version_id = v.id WHERE b.livestream_id = $1 ORDER BY b.created_at DESC LIMIT 1', [s.live]);
    expect(listed.rows[0]!.ids).toEqual([high, middle, low]);
  });

  it('EXP-17 each batch has its own transaction: while the second is awaited the first is done and no audit lock is held; after a failure the next attempt does what is left', async () => {
    const shop = await newShop();
    const [first, second] = [await approvedScenario(h, admin, shop.p), await approvedScenario(h, admin, shop.p)];
    for (const s of [first, second]) expect((await shop.note(s.orders.unpaid, 'Gọi trước')).status).toBe(200);
    await holding('SELECT 1 FROM order_export_batches WHERE id', second.batchId, async (holder) => {
      const marking = shop.recheck({ all: true });
      const waiter = await waitsFor(holder);
      expect(await auditLocks(waiter)).toBe(0);
      expect(await versions(first.batchId)).toEqual(['1 SUPERSEDED', '2 GENERATED']);
      await admin.query('SELECT pg_cancel_backend($1)', [waiter]);
      expect(await marking).toMatch(/^57014 /);
    });
    expect(await versions(second.batchId)).toEqual(['1 PARTIALLY_APPROVED']);
    expect(await shop.recheck({ all: true })).toEqual({ stale: 1, regenerated: 1 });
    expect([await versions(first.batchId), await versions(second.batchId)]).toEqual([['1 SUPERSEDED', '2 GENERATED'], ['1 SUPERSEDED', '2 GENERATED']]);
  });

  it('EXP-18 an order edit that holds the order the recheck waits for: both finish (DL-1)', async () => {
    const shop = await newShop();
    const s = await approvedScenario(h, admin, shop.p);
    expect((await shop.note(s.orders.unpaid, 'Giao buổi sáng')).status).toBe(200);
    let editing!: ReturnType<typeof shop.note>;
    let marking!: ReturnType<typeof shop.recheck>;
    await holding('SELECT 1 FROM order_payment_summaries WHERE order_id', s.orders.deposit, async (holder) => {
      editing = shop.note(s.orders.deposit, 'Giao buổi chiều');
      const editor = await waitsFor(holder); // it holds the order; its audit record comes next
      marking = shop.recheck({ orderId: s.orders.unpaid });
      await waitsFor(editor);
    });
    expect([(await editing).status, await marking]).toEqual([200, { stale: 1, regenerated: 1 }]);
  });

  it('EXP-18 a bank statement import that verifies a payment of the order the recheck waits for: both finish (DL-1)', async () => {
    const shop = await newShop();
    const policy = await h.http().post('/policies/reconciliation/versions').set(bearer(await shop.admin())).send({ value: { autoMatchExactReference: true, autoVerifyExactMatch: true }, reason: 'Theo quyết định của chủ shop' });
    expect((await h.http().post(`/policy-versions/${(policy.body as { id: string }).id}/approve`).set(bearer(shop.p.owner))).status).toBe(200);
    const s = await approvedScenario(h, admin, shop.p);
    const now = new Date().toISOString();
    const recorded = await h.http().post(`/orders/${s.orders.deposit}/payments`).set(bearer(shop.p.staff)).set('Idempotency-Key', randomUUID()).send({ amount: '70000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: now });
    expect(recorded.status, JSON.stringify(recorded.body)).toBe(201);
    const content = `date,amount,description,reference\n${now},70000,CK LSC ${orderRef(s.orders.deposit)},FT1`;
    const upload = () => h.http().post('/reconciliation/statements').set(bearer(shop.p.staff)).set('Idempotency-Key', randomUUID()).send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content }).then((r) => r);
    let importing!: ReturnType<typeof upload>;
    let marking!: ReturnType<typeof shop.recheck>;
    await holding('SELECT 1 FROM payment_transactions WHERE id', (recorded.body as { transaction: { id: string } }).transaction.id, async (holder) => {
      importing = upload();
      const importer = await waitsFor(holder); // it holds the order; its audit record comes next
      marking = shop.recheck({ orderId: s.orders.deposit });
      await waitsFor(importer);
    });
    const imported = await importing;
    expect([imported.status, (imported.body as { items: { status: string }[] }).items.map((i) => i.status), await marking]).toEqual([201, ['CONFIRMED'], { stale: 1, regenerated: 1 }]);
  });

  it('EXP-18 a decision on the batch the recheck comes to next: both finish (DL-2)', async () => {
    const shop = await newShop();
    const [first, second] = [await pendingScenario(h, admin, shop.p), await pendingScenario(h, admin, shop.p)];
    expect((await shop.note(first.orders.unpaid, 'Giao buổi sáng')).status).toBe(200);
    let deciding!: ReturnType<typeof approveAll>;
    let marking!: ReturnType<typeof shop.recheck>;
    await holding('SELECT 1 FROM order_approval_requests WHERE version_id', second.versionId, async (holder) => {
      deciding = approveAll(h, shop.p.owner, second.versionId);
      const decider = await waitsFor(holder); // it holds the second batch; its audit record comes next
      marking = shop.recheck({ all: true });
      await waitsFor(decider);
    });
    expect([(await deciding).status, await marking]).toEqual([201, { stale: 1, regenerated: 1 }]);
    expect([await versions(first.batchId), await versions(second.batchId)]).toEqual([['1 SUPERSEDED', '2 GENERATED'], ['1 PARTIALLY_APPROVED']]);
  });
});
