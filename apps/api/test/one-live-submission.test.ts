import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { MAX_TRIES, ProcessDispatchItem, RetryLaterError } from '../src/modules/shipping/application/dispatch';
import { CarrierAdapters, CarrierResultRepository, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem, type SubmitOutcome } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Phase 11 step 11.B.1 (ADR-016 §3.3 D2.2–D2.3, R-15, R-16; migration 0041): at most one live carrier submission per
 * order, across export items, versions, batches and both sources. ONE-01 … ONE-05, ONE-08 … ONE-10, ONE-12. ONE-07 (the
 * migration preflight) is in migration-0041.test.ts. Carrier calls are counted with the simulator's counters.
 */
describe('one live carrier submission per order (11.B.1: ONE-01..05, ONE-08..10, ONE-12)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'one');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const calls = () => ({ ...sim().calls });
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId, shippingAccountId: account.id });
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  const refusals = async (approvalItemId: string) =>
    (await admin.query<{ data: Record<string, string> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.submission_refused' AND entity_id = $2 ORDER BY seq", [world.a.id, approvalItemId])).rows.map((r) => r.data);
  const liveRows = async (orderId: string) => (await admin.query<{ n: number }>("SELECT count(*)::int AS n FROM carrier_batch_results WHERE order_id = $1 AND status <> 'FAILED_FINAL'", [orderId])).rows[0]!.n;

  /**
   * A MANUAL consolidation of an ended livestream: a second batch with v1 from live data, its files, its approval
   * request, approved by the owner (APPROVE_ALL; ineligible items are rejected with their reasons).
   */
  const pendingBatch = async (live: string) => {
    const run = await h.app.get(ConsolidateLivestream).execute(actor(), live, 'MANUAL');
    const { batch, created } = await h.app.get(CreateBatchForRun).execute(actor(), { runId: run.id, livestreamId: live });
    expect(created).toBe(true);
    const versionId = batch.currentVersionId!;
    const files = await h.app.get(GenerateExportFiles).execute(actor(), versionId);
    await h.app.get(OpenApprovalRequest).execute(actor(), versionId);
    const view = (await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { status: string; contentHash: string; items: { id: string; orderId: string; orderRef: string; exceptionCodes: string[]; ineligibleReasons: string[] }[] };
    expect(view.status).toBe('PENDING_APPROVAL');
    return { versionId, batch, files, view };
  };
  const nextBatch = async (live: string) => {
    const { versionId, batch, files, view } = await pendingBatch(live);
    const d = await h.http().post(`/export-versions/${versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: view.contentHash });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const items = d.body.items as { id: string; orderId: string; outcome: string; reason: string | null; exportItemId: string }[];
    return { versionId, batchId: batch.id, view, files: files.files, item: (orderId: string) => items.find((i) => i.orderId === orderId)! };
  };

  /** approvedScenario (batch 1, approved) and a second batch of the same livestream, approved before anything is sent. */
  const twoBatches = async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const b2 = await nextBatch(s.live);
    expect(b2.item(s.orders.paid).outcome).toBe('APPROVED');
    expect(b2.item(s.orders.deposit).outcome).toBe('APPROVED');
    return { s, b2 };
  };

  it('ONE-01 after a submission, a MANUAL consolidation gives a new batch where the shipped order carries ALREADY_SUBMITTED: in File A, not in File B, not approvable, not submittable', async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    const b2 = await nextBatch(s.live);
    const shipped = b2.view.items.find((i) => i.orderId === s.orders.paid)!;
    expect(shipped.exceptionCodes).toContain('ALREADY_SUBMITTED');
    expect(shipped.ineligibleReasons).toContain('ALREADY_SUBMITTED');
    expect(b2.view.items.find((i) => i.orderId === s.orders.deposit)!.exceptionCodes).not.toContain('ALREADY_SUBMITTED');
    // File A lists all three orders; File B holds only the deposit order (paid: ALREADY_SUBMITTED, unpaid: no address).
    expect(b2.files.map((f) => [f.kind, f.rowCount, f.excludedCount])).toEqual([
      ['SHOP_SUMMARY', 3, 2],
      ['CARRIER_IMPORT', 1, 2],
    ]);
    expect(b2.item(s.orders.paid)).toMatchObject({ outcome: 'REJECTED', reason: expect.stringContaining('ALREADY_SUBMITTED') });
    // Selecting it explicitly is refused (V-6).
    const { versionId: v3Id, view: v3 } = await pendingBatch(s.live);
    const shippedItem = v3.items.find((i) => i.orderId === s.orders.paid)!.id;
    const refused = await h.http().post(`/export-versions/${v3Id}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_SELECTED', approveItemIds: [shippedItem], rejectItems: [], contentHashSeen: v3.contentHash });
    expect([refused.status, refused.body.code]).toEqual([409, 'ITEM_NOT_ELIGIBLE']);
    // Not submittable: its approval item in batch 2 is REJECTED.
    const before = calls();
    expect(await submit(b2.item(s.orders.paid).id)).toEqual({ outcome: 'REFUSED', reason: 'ITEM_NOT_APPROVED' });
    expect(calls()).toEqual(before);
    // A version's own submission does not make it look changed (its rows are excluded from its recomputation).
    const fresh = await h.http().get(`/export-versions/${s.versionId}/freshness`).set(bearer(owner));
    expect([fresh.status, fresh.body.fresh]).toEqual([200, true]);
  });

  it('ONE-02 the database refuses a second row for an order while another row is REQUESTING, SUCCEEDED, FAILED_RETRYABLE, UNKNOWN or MANUAL_RECONCILIATION (both sources); ONE-04 a FAILED_FINAL row without waybill frees it', async () => {
    const { s, b2 } = await twoBatches();
    const c = await admin.connect();
    const insert = (approvalItemId: string, code: string, source: 'API' | 'MANUAL_IMPORT') =>
      c.query(
        source === 'API'
          ? `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
             SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true
               FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`
          : `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated)
             SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, NULL, 'VTP', $3, 'SUCCEEDED', e.final_cod, e.final_cod, $2, 'MANUAL_IMPORT', true
               FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [approvalItemId, source === 'API' ? account.id : `VTP${randomUUID().replace(/-/g, '').slice(0, 12)}`, `${code}-${randomUUID().slice(0, 8)}`],
      );
    /** Tries the second row inside a savepoint: the error, or 'inserted' (then undone). */
    const second = async (source: 'API' | 'MANUAL_IMPORT') => {
      await c.query('SAVEPOINT second');
      try {
        await insert(b2.item(s.orders.paid).id, 'LSC-SECOND', source);
        return 'inserted';
      } catch (e) {
        return (e as { constraint?: string }).constraint ?? (e as Error).message;
      } finally {
        await c.query('ROLLBACK TO SAVEPOINT second');
      }
    };
    const INDEX = 'carrier_batch_results_one_live_per_order';
    try {
      await c.query('BEGIN');
      await insert(s.paid.id, 'LSC-FIRST', 'API');
      const firstId = (await c.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.id;
      const set = (status: string, extra = '') => c.query(`UPDATE carrier_batch_results SET status = '${status}'${extra} WHERE id = $1`, [firstId]);
      const seen: Record<string, string[]> = {};
      seen.REQUESTING = [await second('API'), await second('MANUAL_IMPORT')];
      for (const status of ['FAILED_RETRYABLE', 'UNKNOWN_NEEDS_RECONCILIATION']) {
        await set(status);
        seen[status] = [await second('API'), await second('MANUAL_IMPORT')];
      }
      // MANUAL_RECONCILIATION last: since 0050 (11.B.9a) a row leaves it only through a resolution, so the walk goes
      // through it on a second row of the same transaction instead of leaving it.
      await set('SUCCEEDED', `, waybill = 'SIMONE02${randomUUID().slice(0, 8)}', cod_accepted = cod_sent`);
      seen.SUCCEEDED = [await second('API'), await second('MANUAL_IMPORT')];
      await c.query('ROLLBACK');
      await c.query('BEGIN');
      await insert(s.paid.id, 'LSC-FIRST-MR', 'API');
      const mrId = (await c.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.id;
      await c.query("UPDATE carrier_batch_results SET status = 'MANUAL_RECONCILIATION' WHERE id = $1", [mrId]);
      seen.MANUAL_RECONCILIATION = [await second('API'), await second('MANUAL_IMPORT')];
      for (const status of Object.keys(seen)) expect(seen[status], status).toEqual([INDEX, INDEX]);
      await c.query('ROLLBACK');

      // The first row a MANUAL_IMPORT: an API row of the same order is refused too.
      await c.query('BEGIN');
      await insert(s.paid.id, 'LSC-IMPORTED', 'MANUAL_IMPORT');
      expect(await second('API')).toBe(INDEX);
      await c.query('ROLLBACK');

      // ONE-04 (database side): FAILED_FINAL without a waybill is not live; the order may be submitted again.
      await c.query('BEGIN');
      await insert(s.paid.id, 'LSC-FINAL', 'API');
      await c.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL' WHERE approval_item_id = $1", [s.paid.id]);
      expect(await second('API')).toBe('inserted');
      await c.query('ROLLBACK');
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
  });

  it('ONE-03 while the first row is UNKNOWN, a submission of another export item of the order is refused ORDER_ALREADY_SUBMITTED with zero calls; the unknown row is only looked up', async () => {
    const { s, b2 } = await twoBatches();
    await faults(['TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const before = calls();
    const other = b2.item(s.orders.paid).id;
    expect(await submit(other)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' });
    expect(calls()).toEqual(before);
    expect(await refusals(other)).toEqual([expect.objectContaining({ reason: 'ORDER_ALREADY_SUBMITTED', detectedBy: 'PRECHECK', liveStatus: 'UNKNOWN_NEEDS_RECONCILIATION', liveSource: 'API', orderId: s.orders.paid })]);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: 'LOOKUP_UNAVAILABLE' });
    expect([calls().create - before.create, calls().lookup - before.lookup]).toEqual([0, 1]);
    expect(await liveRows(s.orders.paid)).toBe(1);
    await faults([]);
  });

  it('ONE-04 after a FAILED_FINAL row without a waybill, a new submission of the order through another export item is allowed', async () => {
    const { s, b2 } = await twoBatches();
    await faults(['REJECT']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'FAILED_FINAL', waybill: null });
    await faults([]);
    expect(await submit(b2.item(s.orders.deposit).id)).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '300000' });
    expect(await liveRows(s.orders.deposit)).toBe(1);
  });

  it('ONE-05 a carrier_batch_results row whose order_id differs from its export item is refused by the composite foreign key', async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const forged = `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
      SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, $3, $2, 'GHN', 'LSC-ONE05', 'REQUESTING', e.final_cod, true
        FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`;
    const params = [s.paid.id, account.id, s.orders.deposit];
    // The DB-4 trigger refuses it first (it compares the order too) …
    await expect(admin.query(forged, params)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/DB-4/) });
    // … and without the trigger, the foreign key of 0041 does. Inside a transaction that is rolled back.
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query('ALTER TABLE carrier_batch_results DISABLE TRIGGER carrier_batch_results_guard');
      await expect(c.query(forged, params)).rejects.toMatchObject({ code: '23503', constraint: 'carrier_batch_results_export_item_order_fkey' });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  /**
   * ONE-08 / ONE-09 / Q2: n orders, each in two batches with a current approved version, so every repetition races on
   * an order of its own. Built once through the public API and the worker's use cases.
   */
  const manyOrdersTwoBatches = async (n: number) => {
    const sfx = randomUUID().slice(0, 6);
    const product = (await h.http().post('/products').set(bearer(owner)).send({ name: `Quần ${sfx}`, variants: [{ sku: `QU-${sfx}`, price: '400000', sellableQty: n + 5 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: socialId, title: `Live đua ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: product.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));
    const authors = Array.from({ length: n }, (_, i) => `racer${i}-${sfx}`);
    const imported = await h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: authors.map((a, i) => ({ platformCommentId: `${a}-${live}`, authorPlatformId: a, authorName: a, text: 'B7', platformCreatedAt: new Date(Date.now() - 600_000 + i * 1000).toISOString() })) });
    expect(imported.status, JSON.stringify(imported.body)).toBeLessThan(300);
    const orders = (await admin.query<{ id: string; customer_id: string }>('SELECT id, customer_id FROM orders WHERE livestream_id = $1 ORDER BY created_at, id', [live])).rows;
    expect(orders).toHaveLength(n);
    for (const o of orders) {
      const addr = (await h.http().post(`/customers/${o.customer_id}/addresses`).set(bearer(owner)).send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '7 Tràng Tiền' })).body as { id: string };
      const v = ((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body as { version: number }).version;
      await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ addressId: addr.id });
    }
    await h.http().post(`/livestreams/${live}/end`).set(bearer(owner));
    const first = await nextBatch(live);
    const second = await nextBatch(live);
    return orders.map((o) => {
      const a = first.item(o.id);
      const b = second.item(o.id);
      expect([a.outcome, b.outcome]).toEqual(['APPROVED', 'APPROVED']);
      return { orderId: o.id, a: a.id, b: b.id };
    });
  };

  /** Holds every insertRequesting call until `parties` of them have arrived, then releases them together. */
  const holdInserts = (parties: number) => {
    const repo = h.app.get(CarrierResultRepository);
    const original = repo.insertRequesting.bind(repo);
    let arrived = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    repo.insertRequesting = async (...args) => {
      arrived++;
      if (arrived === parties) open();
      await gate;
      return original(...args);
    };
    return {
      /** Opens the gate early: a worker that ended before its insert must not leave the other waiting until the timeout. */
      open: () => open(),
      restore: () => {
        repo.insertRequesting = original;
      },
    };
  };

  it('ONE-08 two workers on one order through two current approved versions, released together at the insert: one call, one row, the other refused ORDER_ALREADY_SUBMITTED and audited — 50 times', async () => {
    const REPETITIONS = 50;
    const built = Date.now();
    const races = await manyOrdersTwoBatches(REPETITIONS);
    const setupMs = Date.now() - built;
    const started = Date.now();
    for (const [n, r] of races.entries()) {
      const before = calls();
      const gate = holdInserts(2);
      let outcomes: SubmitOutcome[];
      try {
        // A worker that finishes without reaching the insert opens the gate; the assertions below then fail clearly.
        outcomes = await Promise.all([submit(r.a).finally(gate.open), submit(r.b).finally(gate.open)]);
      } finally {
        gate.restore();
      }
      const refused = outcomes.filter((o) => o.outcome === 'REFUSED');
      expect(refused, `repetition ${n + 1}`).toEqual([{ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' }]);
      expect(outcomes.filter((o) => o.outcome === 'SUCCEEDED'), `repetition ${n + 1}`).toHaveLength(1);
      expect(calls().create - before.create, `repetition ${n + 1}`).toBe(1);
      expect((await admin.query('SELECT count(*)::int AS n FROM carrier_batch_results WHERE order_id = $1', [r.orderId])).rows[0].n, `repetition ${n + 1}`).toBe(1);
      const loser = outcomes[0]!.outcome === 'REFUSED' ? r.a : r.b;
      expect(await refusals(loser), `repetition ${n + 1}`).toEqual([expect.objectContaining({ reason: 'ORDER_ALREADY_SUBMITTED', detectedBy: 'UNIQUE_INDEX', orderId: r.orderId })]);
    }
    // Q2: the timing is reported, so the founder can judge whether ONE-08 stays in the default suite.
    console.log(`ONE-08 timing: setup ${setupMs} ms, ${REPETITIONS} races ${Date.now() - started} ms`);
    expect((await admin.query('SELECT * FROM audit_verify_chain($1)', [world.a.id])).rows[0].ok).toBe(true);
  }, 180_000);

  it('ONE-09 the first worker inserts and then rolls back while the second waits on it: the second proceeds; still exactly one call', async () => {
    const [r] = await manyOrdersTwoBatches(1);
    const repo = h.app.get(CarrierResultRepository);
    const original = repo.insertRequesting.bind(repo);
    let releaseB!: () => void;
    const bMayInsert = new Promise<void>((resolve) => (releaseB = resolve));
    /** Polls until a backend running an INSERT into carrier_batch_results is blocked by A's own backend (pg_blocking_pids). */
    const secondIsWaiting = async (blockerPid: number) => {
      const deadline = Date.now() + 20_000;
      for (;;) {
        const w = await admin.query("SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid)) AND query LIKE 'INSERT INTO carrier_batch_results%'", [blockerPid]);
        if (w.rowCount) return;
        if (Date.now() > deadline) throw new Error('the second worker never waited on the first one');
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    repo.insertRequesting = async (tx, row) => {
      if (row.approvalItemId === r!.b) {
        await bMayInsert;
        return original(tx, row);
      }
      await original(tx, row); // A's row exists, uncommitted
      const pid = (await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid;
      releaseB();
      await secondIsWaiting(pid);
      throw new Error('ONE-09: the first worker fails after its insert; its transaction rolls back');
    };
    const before = calls();
    try {
      const [a, b] = await Promise.allSettled([submit(r!.a), submit(r!.b)]);
      expect(a).toMatchObject({ status: 'rejected', reason: { message: expect.stringMatching(/ONE-09/) } });
      expect(b).toMatchObject({ status: 'fulfilled', value: { outcome: 'SUCCEEDED' } });
    } finally {
      repo.insertRequesting = original;
    }
    expect(calls().create - before.create).toBe(1);
    expect((await admin.query('SELECT approval_item_id FROM carrier_batch_results WHERE order_id = $1', [r!.orderId])).rows).toEqual([{ approval_item_id: r!.b }]);
  }, 60_000);

  it('ONE-10 a dispatch whose item is refused ORDER_ALREADY_SUBMITTED continues with the other items and reports the refusal', async () => {
    const { s, b2 } = await twoBatches();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' }); // through batch 1, after batch 2 was approved
    const d = await h.http().post(`/export-versions/${b2.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    expect(d.body.itemCount).toBe(2);
    const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2 ORDER BY created_at, id", [world.a.id, d.body.dispatchId])).rows;
    const before = calls();
    const outcomes: string[] = [];
    for (const j of jobs) {
      for (let attempt = 0; attempt <= MAX_TRIES; attempt++) {
        try {
          outcomes.push((await h.app.get(ProcessDispatchItem).execute(world.a.id, j.payload.dispatchItemId)).outcome);
          break;
        } catch (e) {
          if (!(e instanceof RetryLaterError)) throw e;
        }
      }
    }
    expect(outcomes.sort()).toEqual(['REFUSED:ORDER_ALREADY_SUBMITTED', 'SUCCEEDED']);
    expect(calls().create - before.create).toBe(1);
    const view = (await h.http().get(`/export-versions/${b2.versionId}/submissions`).set(bearer(owner))).body as { dispatches: { completedAt: string | null; items: { approvalItemId: string; outcome: string }[] }[] };
    expect(view.dispatches[0]!.items.find((i) => i.approvalItemId === b2.item(s.orders.paid).id)!.outcome).toBe('REFUSED:ORDER_ALREADY_SUBMITTED');
    expect(((await h.http().get(`/export-versions/${b2.versionId}`).set(bearer(owner))).body as { status: string }).status).toBe('PARTIALLY_SUBMITTED');
  });

  it('ONE-12 a portal result for an order that already has a live API row is not recorded; the import lists it for review with the reason and audits it', async () => {
    const { s, b2 } = await twoBatches();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    const ref = (orderId: string) => b2.view.items.find((i) => i.orderId === orderId)!.orderRef;
    const csv = `Ma don hang,Ma van don\n${ref(s.orders.paid)},VTP${randomUUID().replace(/-/g, '').slice(0, 10)}\n${ref(s.orders.deposit)},VTP${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const r = await h.http().post(`/export-versions/${b2.versionId}/carrier-results/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'VTP', filename: 'ket-qua.csv', csv });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const v = r.body as { id: string; matchedCount: number; reviewCount: number; rows: { lineNo: number; outcome: string; detail: string | null; resultId: string | null }[] };
    expect([v.matchedCount, v.reviewCount]).toEqual([1, 1]);
    expect(v.rows.find((x) => x.lineNo === 2)).toMatchObject({ outcome: 'ALREADY_SUBMITTED', resultId: null, detail: expect.stringMatching(/^ORDER_ALREADY_SUBMITTED: .*live API submission \(SUCCEEDED\)/) });
    expect(v.rows.find((x) => x.lineNo === 3)).toMatchObject({ outcome: 'MATCHED' });
    expect((await admin.query("SELECT count(*)::int AS n FROM carrier_batch_results WHERE order_id = $1 AND source = 'MANUAL_IMPORT'", [s.orders.paid])).rows[0].n).toBe(0);
    const audited = (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.import_row_refused' AND entity_id = $2", [world.a.id, v.id])).rows;
    expect(audited).toEqual([{ data: expect.objectContaining({ reason: 'ORDER_ALREADY_SUBMITTED', lineNo: 2, liveSource: 'API', liveStatus: 'SUCCEEDED', approvalItemId: b2.item(s.orders.paid).id }) }]);
    expect((await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.results_imported' AND entity_id = $2", [world.a.id, v.id])).rows[0].data).toMatchObject({ matched: 1, review: 1, orderAlreadySubmitted: 1 });
  });

  it('TRN-04 an order whose waybill was imported is not sent by API through another version: ORDER_ALREADY_SUBMITTED, no call, audited', async () => {
    const { s, b2 } = await twoBatches();
    const ref = b2.view.items.find((i) => i.orderId === s.orders.deposit)!.orderRef;
    const r = await h.http().post(`/export-versions/${b2.versionId}/carrier-results/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'VTP', filename: 'kq.csv', csv: `Ma don hang,Ma van don\n${ref},VTP${randomUUID().replace(/-/g, '').slice(0, 10)}` });
    expect([r.status, r.body.matchedCount], JSON.stringify(r.body)).toEqual([201, 1]);
    const before = calls();
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' });
    expect(calls()).toEqual(before);
    expect((await refusals(s.deposit.id)).at(-1)).toMatchObject({ reason: 'ORDER_ALREADY_SUBMITTED', liveSource: 'MANUAL_IMPORT', liveStatus: 'SUCCEEDED', detectedBy: 'PRECHECK' });
    expect(await liveRows(s.orders.deposit)).toBe(1);
  });
});
