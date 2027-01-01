import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { z } from 'zod';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { ProcessDispatchItem } from '../src/modules/shipping/application/dispatch';
import { OpenOrderHold } from '../src/modules/shipping/application/order-hold';
import { OrderHoldRepository } from '../src/modules/shipping/application/order-hold-ports';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import type { Tx } from '../src/shared/application/transaction';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { truncateAnswer } from './support/truncate';
import { createWorld, type World } from './support/world';

/**
 * Phase 11 step 12b (docs/phase-11/HOLD_DESIGN_12A.md; ADR-016_T6_TF1_OPTIONS §AX, HD-1 … HD-8): the durable
 * reconciliation hold of an order. The opener is called directly (its route and permission are 12c); a hold is
 * resolved in these tests only by writing the RESOLVED event and the hold row as 12d will (as the admin role).
 */
describe('order hold (12b: HD-1 … HD-8)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;
  let account2: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'hld');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    const mk = async (carrierCode: string) =>
      (await h.http().post('/shipping-accounts').set(bearer(owner)).send({ carrierCode, displayName: `${carrierCode} mô phỏng`, simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })).body as ShippingAccountRow;
    account = await mk('GHN');
    account2 = await mk('GHTK');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: world.a.admin.id });
  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  type Scenario = Awaited<ReturnType<typeof scenario>>;
  const submit = (approvalItemId: string, acc = account) => h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: acc.id });
  const sim = (acc = account) => h.app.get(CarrierAdapters).for(acc) as SimulatedCarrier;
  const open = (orderId: string, evidence: Record<string, unknown> = { carrierCode: 'GHN', waybill: 'GHN-LATE-1' }) =>
    h.app.get(OpenOrderHold).execute(actor(), { orderId, source: 'PERSON_REPORT', reason: 'khách báo có hai vận đơn', evidence });
  const holdOf = async (orderId: string) => (await admin.query<{ id: string; state: string; case_no: number }>('SELECT id, state, case_no FROM order_holds WHERE order_id = $1', [orderId])).rows[0];
  const eventsOf = async (orderId: string) => (await admin.query<{ kind: string; case_no: number; detail: Record<string, unknown> }>('SELECT e.kind, e.case_no, e.detail FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1 ORDER BY e.created_at, e.id', [orderId])).rows;
  const rowsOf = async (approvalItemId: string) => (await admin.query<{ id: string; status: string }>('SELECT id, status FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows;
  const count = async (sql: string, args: unknown[]) => (await admin.query<{ n: number }>(sql, args)).rows[0]!.n;
  const audits = (orderId: string) => count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'order.hold_opened' AND entity_id = $2::text", [world.a.id, orderId]);
  const outbox = (orderId: string) => count("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.hold_opened' AND payload->>'orderId' = $2", [world.a.id, orderId]);

  /** Inserts a carrier row of the deposit order directly (an API row of `account`). */
  const insertRow = async (s: Scenario, status: string, extra: { waybill?: string; accepted?: string; uncertain?: boolean } = {}) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      const r = await c.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated, created_by, uncertain_at, shipping_account_id)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, $3, e.final_cod, $4::numeric, $5, 'API', true, $6, $7, $8::uuid
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1 RETURNING id`,
        [s.deposit.id, `LSC-HD-${randomUUID().slice(0, 8)}`, status, extra.accepted ?? null, extra.waybill ?? null, world.a.staff.id, extra.uncertain ? new Date() : null, account.id],
      );
      await c.query('COMMIT');
      return r.rows[0].id as string;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };

  /** Writes what the resolution of 12d will write: the RESOLVED event, then the hold row. */
  const resolveAsAdmin = async (orderId: string) => {
    const hold = (await holdOf(orderId))!;
    const key = `t/${world.a.id}/order-holds/${randomUUID()}.pdf`;
    const content = Buffer.from('%PDF-1.4 evidence');
    await admin.query('INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, $3, $4, $5)', [world.a.id, key, content, 'a'.repeat(64), content.length]);
    await admin.query("INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, actor_user_id, reason, detail, evidence_storage_key) VALUES ($1, $2, $3, 'RESOLVED', $4, 'đã huỷ vận đơn thừa', '{}', $5)", [world.a.id, hold.id, hold.case_no, world.a.owner.id, key]);
    await admin.query("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE id = $1", [hold.id, world.a.owner.id]);
  };

  /** Hooks still installed when a test ends (an assertion that failed midway): released and restored, so no test hangs on a held lock. */
  const installed: { release: () => void }[] = [];
  afterEach(() => {
    for (const hk of installed.splice(0)) hk.release();
  });

  /** Holds `method` of a repository (or gate) after its real call, until `release()`; reports the backend pid. */
  const holdAfter = <T extends object>(target: T, method: keyof T & string) => {
    const original = (target[method] as unknown as (...a: unknown[]) => Promise<unknown>).bind(target);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reached!: (pid: number) => void;
    const pid = new Promise<number>((r) => (reached = r));
    Object.defineProperty(target, method, {
      value: async (tx: Tx, ...rest: unknown[]) => {
        const out = await original(tx, ...rest);
        reached((await queryOne(tx, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
        await gate;
        return out;
      },
      configurable: true,
    });
    const hook = {
      pid,
      release: () => {
        release();
        Object.defineProperty(target, method, { value: original, configurable: true });
      },
    };
    installed.push(hook);
    return hook;
  };
  const waitBlockedBy = async (holderPid: number) => {
    for (let i = 0; i < 200; i++) {
      const n = (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [holderPid])).rows[0]!.n;
      if (n > 0) return n;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('nothing waited for the holder');
  };

  it('HD-1 one hold row per order, independent of the carrier and of the version; CLEAR is no row; the key never changes', async () => {
    const s = await scenario();
    expect(await holdOf(s.orders.deposit)).toBeUndefined(); // CLEAR
    const first = await open(s.orders.deposit);
    expect(first).toMatchObject({ caseNo: 1, event: 'OPENED', inFlight: [] });
    expect(await holdOf(s.orders.deposit)).toMatchObject({ state: 'OPEN', case_no: 1 });
    // The hold knows no carrier and no version: a second account (another carrier) is blocked too.
    expect(await submit(s.deposit.id, account2)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    // A second opening of an open hold is more evidence of the same case: no second row.
    expect(await open(s.orders.deposit, { carrierCode: 'GHTK', waybill: 'GHTK-LATE-2' })).toMatchObject({ holdId: first.holdId, caseNo: 1, event: 'EVIDENCE_ADDED' });
    expect(await count('SELECT count(*)::int AS n FROM order_holds WHERE order_id = $1', [s.orders.deposit])).toBe(1);
    await expect(admin.query("INSERT INTO order_holds (tenant_id, order_id) VALUES ($1, $2)", [world.a.id, s.orders.deposit])).rejects.toMatchObject({ code: '23505' });
    await expect(admin.query('UPDATE order_holds SET order_id = $2 WHERE id = $1', [first.holdId, s.orders.paid])).rejects.toMatchObject({ code: '23000' });
    expect((await eventsOf(s.orders.deposit)).map((e) => [e.kind, e.case_no])).toEqual([['OPENED', 1], ['EVIDENCE_ADDED', 1]]);
  });

  it('HD-2 the hold, the event, the audit record and the outbox event commit together; a failure leaves none', async () => {
    const s = await scenario();
    const repo = h.app.get(OrderHoldRepository);
    const original = repo.addEvent.bind(repo);
    Object.defineProperty(repo, 'addEvent', { value: () => Promise.reject(new Error('event write failed')), configurable: true });
    try {
      await expect(open(s.orders.deposit)).rejects.toThrow('event write failed');
    } finally {
      Object.defineProperty(repo, 'addEvent', { value: original, configurable: true });
    }
    expect(await holdOf(s.orders.deposit)).toBeUndefined();
    expect([await audits(s.orders.deposit), await outbox(s.orders.deposit)]).toEqual([0, 0]);
    await open(s.orders.deposit);
    expect(await holdOf(s.orders.deposit)).toMatchObject({ state: 'OPEN' });
    expect((await eventsOf(s.orders.deposit)).map((e) => e.kind)).toEqual(['OPENED']);
    expect([await audits(s.orders.deposit), await outbox(s.orders.deposit)]).toEqual([1, 1]);
  });

  it('HD-3 the submission (dispatch and retry paths) is refused while the hold is OPEN: no REQUESTING row, no carrier call; any version, any carrier', async () => {
    const s = await scenario();
    await open(s.orders.deposit);
    const before = { ...sim().calls };
    expect(await submit(s.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    expect(await rowsOf(s.deposit.id)).toEqual([]);
    expect({ ...sim().calls }).toEqual(before);
    // The dispatch route (the consumer of each item goes through the same use case): the item is refused and nothing is created.
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2", [world.a.id, d.body.dispatchId])).rows;
    expect(jobs.length).toBeGreaterThanOrEqual(2);
    for (const j of jobs) await h.app.get(ProcessDispatchItem).execute(world.a.id, j.payload.dispatchItemId); // what the worker does for each item
    // This item (the deposit order) was refused by the hold; the order without a hold was submitted.
    expect(await count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.submission_refused' AND entity_id = $2::text AND data->>'reason' = 'ORDER_HOLD_OPEN'", [world.a.id, s.deposit.id])).toBeGreaterThanOrEqual(1);
    expect(await rowsOf(s.deposit.id)).toEqual([]);
    expect(await rowsOf(s.paid.id)).toEqual([expect.objectContaining({ status: 'SUCCEEDED' })]);
    // The retry path: a FAILED_RETRYABLE row of the order is not restarted while the hold is open (code), nor by SQL (trigger).
    const s2 = await scenario();
    const retryable = await insertRow(s2, 'FAILED_RETRYABLE');
    await open(s2.orders.deposit);
    expect(await submit(s2.deposit.id)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    expect((await rowsOf(s2.deposit.id))[0]).toMatchObject({ id: retryable, status: 'FAILED_RETRYABLE' });
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'REQUESTING' WHERE id = $1", [retryable])).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/HD-3/) });
    // The hold is resolved: the same item goes through (a hold is released by the resolution only).
    await resolveAsAdmin(s2.orders.deposit);
    expect(await submit(s2.deposit.id)).toMatchObject({ outcome: 'SUCCEEDED' });
  });

  it('HD-3 (database) no new carrier row while the hold is OPEN: a new requesting, imported or placeholder row is refused; rows already there still move (the evidence is not trapped)', async () => {
    const s = await scenario();
    const s2 = await scenario();
    const existing = await insertRow(s2, 'UNKNOWN_NEEDS_RECONCILIATION', { uncertain: true });
    await open(s.orders.deposit);
    await open(s2.orders.deposit);
    await expect(insertRow(s, 'REQUESTING')).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/HD-3/) });
    await expect(insertRow(s, 'SUCCEEDED', { waybill: `GHN${randomUUID().slice(0, 8)}`, accepted: '300000' })).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/HD-3/) });
    expect(await rowsOf(s.deposit.id)).toEqual([]);
    // A new File B placeholder start is refused too (an imported waybill is also a waybill).
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [s.versionId]);
      await expect(
        c.query(
          `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, uncertain_at)
           SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, 'MANUAL_SUBMITTING', e.final_cod, 'MANUAL_IMPORT', true, $3, now()
             FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
          [s.deposit.id, `LSC-FB-${randomUUID().slice(0, 8)}`, world.a.staff.id],
        ),
      ).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/HD-3/) });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
    // Negative: an existing row still changes status (a lookup or a resolution finds the evidence there).
    await admin.query("UPDATE carrier_batch_results SET status = 'MANUAL_RECONCILIATION' WHERE id = $1", [existing]);
    expect((await rowsOf(s2.deposit.id))[0]).toMatchObject({ status: 'MANUAL_RECONCILIATION' });
  });

  it('HD-4 the gate and the opener never read the audit log: the hold row is read by tenant and order only (source)', () => {
    const src = readFileSync(path.join(__dirname, '../src/modules/shipping/infrastructure/pg-order-hold.repository.ts'), 'utf8');
    expect(src).not.toMatch(/audit_logs/);
    const use = readFileSync(path.join(__dirname, '../src/modules/shipping/application/order-hold.ts'), 'utf8');
    expect(use).not.toMatch(/audit_logs|AuditReader/);
  });

  it('HD-4 (database) the two trigger functions of the hold do not mention the audit log', async () => {
    const defs = (await admin.query<{ def: string }>("SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p WHERE p.proname IN ('order_holds_guard', 'carrier_batch_results_hold_guard')")).rows;
    expect(defs).toHaveLength(2);
    for (const d of defs) expect(d.def).not.toMatch(/audit_logs/);
  });

  it('HD-5 (database) a hold is created OPEN, resolved only with its RESOLVED event by the resolver, reopened as the next case, never deleted', async () => {
    const s = await scenario();
    const opened = await open(s.orders.deposit);
    // No timer, no plain update, no delete.
    await expect(admin.query("UPDATE order_holds SET state = 'RESOLVED', resolved_at = now(), resolved_by = $2 WHERE id = $1", [opened.holdId, world.a.owner.id])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('UPDATE order_holds SET case_no = 2 WHERE id = $1', [opened.holdId])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('DELETE FROM order_holds WHERE id = $1', [opened.holdId])).rejects.toMatchObject({ code: '23000' });
    expect(await truncateAnswer(admin, 'order_holds CASCADE')).toMatch(/^42501 TRUNCATE is not allowed on append-only table order_holds/);
    // A RESOLVED event needs a person, a reason and stored evidence (CHECK).
    await expect(admin.query("INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, detail) VALUES ($1, $2, 1, 'RESOLVED', '{}')", [world.a.id, opened.holdId])).rejects.toMatchObject({ code: '23514' });
    await resolveAsAdmin(s.orders.deposit);
    expect(await holdOf(s.orders.deposit)).toMatchObject({ state: 'RESOLVED', case_no: 1 });
    // The events never change.
    await expect(admin.query("UPDATE order_hold_events SET reason = 'x' WHERE hold_id = $1", [opened.holdId])).rejects.toMatchObject({ message: expect.stringMatching(/./) });
    // A new late success after RESOLVED reopens the same row as case 2.
    const again = await open(s.orders.deposit, { carrierCode: 'GHN', waybill: 'GHN-LATE-3' });
    expect(again).toMatchObject({ holdId: opened.holdId, caseNo: 2, event: 'REOPENED' });
    expect(await holdOf(s.orders.deposit)).toMatchObject({ state: 'OPEN', case_no: 2 });
    expect((await eventsOf(s.orders.deposit)).map((e) => [e.kind, e.case_no])).toEqual([['OPENED', 1], ['RESOLVED', 1], ['REOPENED', 2]]);
    // The application role cannot delete or update outside its columns.
    const priv = (await admin.query("SELECT has_table_privilege('lsc_app', 'order_holds', 'DELETE') AS d, has_table_privilege('lsc_app', 'order_hold_events', 'UPDATE') AS u, has_column_privilege('lsc_app', 'order_holds', 'order_id', 'UPDATE') AS k")).rows[0];
    expect(priv).toEqual({ d: false, u: false, k: false });
  });

  it('HD-6 a submission racing the opening: either it completes first (its REQUESTING row is recorded as an in-flight duplicate risk) or it sees the hold and stops; no third outcome', async () => {
    // (a) the submission holds the order FOR SHARE until its REQUESTING row commits; the opener waits for it.
    const a = await scenario();
    const gate = h.app.get(SubmissionGate);
    const hook = holdAfter(gate, 'lockOrderShared');
    const submitting = submit(a.deposit.id);
    const holder = await hook.pid;
    const opening = open(a.orders.deposit);
    await waitBlockedBy(holder);
    expect(await holdOf(a.orders.deposit)).toBeUndefined(); // nothing written while the submission holds the order
    hook.release();
    const [out, opened] = await Promise.all([submitting, opening]);
    expect(out).toMatchObject({ outcome: 'SUCCEEDED' });
    expect(opened.inFlight).toHaveLength(1); // the row the submission wrote is seen by the opener
    // The opener runs as soon as the submission's first transaction commits: the row is usually still REQUESTING (the carrier call
    // is in flight): that is the duplicate risk the event records; if the call had already settled, the row is SUCCEEDED and there is none.
    const seen = (await eventsOf(a.orders.deposit))[0]!.detail as { inFlight: { status: string }[]; duplicateRisk: boolean };
    expect(['REQUESTING', 'SUCCEEDED']).toContain(seen.inFlight[0]!.status);
    expect(seen.duplicateRisk).toBe(seen.inFlight[0]!.status !== 'SUCCEEDED');
    // (b) the opener holds the order FOR UPDATE with the hold inserted; the submission waits, then sees OPEN and stops.
    const b = await scenario();
    const repo = h.app.get(OrderHoldRepository);
    const hook2 = holdAfter(repo, 'insert');
    const opening2 = open(b.orders.deposit);
    const holder2 = await hook2.pid;
    const before = { ...sim().calls };
    const submitting2 = submit(b.deposit.id);
    await waitBlockedBy(holder2);
    expect(await rowsOf(b.deposit.id)).toEqual([]);
    hook2.release();
    const [, out2] = await Promise.all([opening2, submitting2]);
    expect(out2).toEqual({ outcome: 'REFUSED', reason: 'ORDER_HOLD_OPEN' });
    expect(await rowsOf(b.deposit.id)).toEqual([]);
    expect({ ...sim().calls }).toEqual(before);
  });

  it('HD-7 the opener holds the order FOR UPDATE and waits for nothing else: a payment on the order waits for it, then proceeds; no deadlock', async () => {
    const s = await scenario();
    const repo = h.app.get(OrderHoldRepository);
    const hook = holdAfter(repo, 'insert');
    const opening = open(s.orders.deposit);
    const holder = await hook.pid;
    const paying = s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    await waitBlockedBy(holder);
    hook.release();
    await Promise.all([opening, paying]);
    expect(await holdOf(s.orders.deposit)).toMatchObject({ state: 'OPEN' });
    expect(await count("SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = $1", [s.orders.deposit])).toBeGreaterThanOrEqual(1);
  });
});
