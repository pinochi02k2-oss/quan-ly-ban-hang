import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CheckPostSubmissionChange, CheckPostSubmissionChangeForTenant } from '../src/modules/shipping/application/tracking';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/**
 * Phase 11 step 11.B.11 (ADR-016 O-07, founder criteria for O-07; plan approved 2026-12-12): CheckPostSubmissionChange
 * looks at every live carrier row of the order, with or without a shipment. ONE-25, CNF-20 (the check after a policy
 * activation). Rows are written directly (the submission paths that produce each status are tested elsewhere).
 */
describe('post-submission change on carrier result rows (11.B.11: ONE-25, CNF-20)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'pse');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    accountId = ((await h.http().post('/shipping-accounts').set(bearer(owner)).send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  type Scenario = Awaited<ReturnType<typeof scenario>>;

  /** One live carrier row for the deposit order (COD 300000) in the given state, written directly. */
  const insertRow = async (s: Scenario, status: string, extra: { codAccepted?: string; waybill?: string; channel?: 'FILE_B'; uncertain?: boolean } = {}) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      if (extra.channel) await c.query("UPDATE order_export_versions SET submission_channel = 'FILE_B' WHERE id = $1", [s.versionId]);
      const id = (
        await c.query(
          `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated, created_by, uncertain_at, shipping_account_id)
           SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, $3, e.final_cod, $4::numeric, $5, $6, true, $7, $8, $9::uuid
             FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1 RETURNING id`,
          [s.deposit.id, `LSC-PS-${randomUUID().slice(0, 8)}`, status, extra.codAccepted ?? null, extra.waybill ?? null, extra.channel ? 'MANUAL_IMPORT' : 'API', world.a.staff.id, extra.uncertain ? new Date() : null, extra.channel ? null : accountId],
        )
      ).rows[0].id as string;
      await c.query('COMMIT');
      return id;
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };
  const exceptionsOf = async (orderId: string) =>
    (await admin.query<{ result_id: string; kind: string; status: string; detail: Record<string, string | null> }>('SELECT result_id, kind, status, detail FROM carrier_result_exceptions WHERE order_id = $1 ORDER BY created_at', [orderId])).rows;
  const auditOf = async (resultId: string) => (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.post_submission_change' AND entity_id = $2::text", [world.a.id, resultId])).rows;
  const events = async (resultId: string) => (await admin.query("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.exception_opened' AND payload->>'resultId' = $2", [world.a.id, resultId])).rows[0].n as number;

  const CASES: { status: string; extra?: Parameters<typeof insertRow>[2] }[] = [
    { status: 'REQUESTING' },
    { status: 'SUCCEEDED', extra: { codAccepted: '300000', waybill: `GHN${randomUUID().slice(0, 8)}` } },
    { status: 'FAILED_RETRYABLE' },
    { status: 'UNKNOWN_NEEDS_RECONCILIATION', extra: { uncertain: true } },
    { status: 'MANUAL_RECONCILIATION', extra: { uncertain: true } },
    { status: 'MANUAL_SUBMITTING', extra: { channel: 'FILE_B', uncertain: true } },
  ];

  for (const c of CASES) {
    it(`ONE-25 a ${c.status} row${c.status === 'SUCCEEDED' ? ' without a shipment' : ''} gets one exception when the COD changes after the order reached the carrier; a repeat opens no second one`, async () => {
      const s = await scenario();
      const id = await insertRow(s, c.status, c.extra);
      // Unchanged COD: nothing.
      expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 0 });
      expect(await exceptionsOf(s.orders.deposit)).toEqual([]);
      // A payment after the carrier row: the live COD falls from 300000 to 200000.
      await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
      expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 1 });
      expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 0 });
      expect(await exceptionsOf(s.orders.deposit)).toEqual([
        { result_id: id, kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', status: 'OPEN', detail: { carrierCodSent: '300000', carrierCodAccepted: c.extra?.codAccepted ?? null, liveFinalCod: '200000', resultStatus: c.status } },
      ]);
      expect(await auditOf(id)).toHaveLength(1);
      expect(await events(id)).toBe(1);
      expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.paid)).toEqual({ opened: 0 }); // an order that did not change
    });
  }

  it('ONE-25 the COD accepted by the carrier counts too: a SUCCEEDED row whose accepted COD differs from the live COD opens an exception even when the COD sent matches', async () => {
    const s = await scenario();
    const id = await insertRow(s, 'SUCCEEDED', { codAccepted: '250000', waybill: `GHN${randomUUID().slice(0, 8)}` });
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 1 }); // live 300000 = sent, accepted 250000
    expect((await exceptionsOf(s.orders.deposit))[0]).toMatchObject({ result_id: id, detail: { carrierCodSent: '300000', carrierCodAccepted: '250000', liveFinalCod: '300000' } });
  });

  it('ONE-25 a row that has a live shipment is covered by the shipment check only (no second exception on the row); a row of another order is not touched', async () => {
    const s = await scenario();
    const id = await insertRow(s, 'SUCCEEDED', { codAccepted: '300000', waybill: `GHN${randomUUID().slice(0, 8)}` });
    await admin.query(
      `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, carrier_code, waybill, status, cod_amount, is_simulated)
       SELECT r.tenant_id, r.id, r.version_id, r.export_item_id, r.order_id, r.carrier_code, r.waybill, 'CREATED', r.cod_accepted, true FROM carrier_batch_results r WHERE r.id = $1`,
      [id],
    );
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 1 }); // the shipment's exception
    expect(await exceptionsOf(s.orders.deposit)).toEqual([]); // none on the row
    expect((await admin.query('SELECT count(*)::int AS n FROM shipment_exceptions x JOIN shipments sh ON sh.id = x.shipment_id WHERE sh.order_id = $1', [s.orders.deposit])).rows[0].n).toBe(1);
  });

  it('ONE-25 a SUCCEEDED row whose accepted COD equals the live COD but differs from the COD sent opens an exception (the comparison is with both amounts; CARRIER_COD_MISMATCH covers the carrier side)', async () => {
    const s = await scenario();
    await insertRow(s, 'SUCCEEDED', { codAccepted: '200000', waybill: `GHN${randomUUID().slice(0, 8)}` });
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT'); // live 200000 = accepted, sent 300000
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 1 });
  });

  it('ONE-25 a closed row (FAILED_FINAL) is not live: a COD change opens nothing', async () => {
    const s = await scenario();
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.staff.id]);
      await c.query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, carrier_code, client_order_code, status, cod_sent, source, is_simulated, created_by, shipping_account_id)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, 'GHN', $2, 'FAILED_FINAL', e.final_cod, 'API', true, $3, $4::uuid
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.deposit.id, `LSC-PS-${randomUUID().slice(0, 8)}`, world.a.staff.id, accountId],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    expect(await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit)).toEqual({ opened: 0 });
    expect(await exceptionsOf(s.orders.deposit)).toEqual([]);
  });

  it('CNF-20 the check after a policy activation covers every order with a live carrier row; the same cause is not opened twice', async () => {
    const s = await scenario();
    const id = await insertRow(s, 'REQUESTING');
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT'); // the live COD differs now; the per-order check is not called (as if its event were lost)
    const r1 = await h.app.get(CheckPostSubmissionChangeForTenant).execute(actor());
    expect(r1.orders).toBeGreaterThanOrEqual(1);
    expect((await exceptionsOf(s.orders.deposit)).map((x) => x.result_id)).toEqual([id]);
    const r2 = await h.app.get(CheckPostSubmissionChangeForTenant).execute(actor());
    expect(r2.opened).toBe(0);
    expect(await exceptionsOf(s.orders.deposit)).toHaveLength(1);
  });

  it('the exception table can only be read and inserted by the application role (database)', async () => {
    const s = await scenario();
    const id = await insertRow(s, 'REQUESTING');
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    await h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit);
    expect((await exceptionsOf(s.orders.deposit)).map((x) => x.result_id)).toEqual([id]);
    const priv = (await admin.query("SELECT has_table_privilege('lsc_app', 'carrier_result_exceptions', 'DELETE') AS d, has_table_privilege('lsc_app', 'carrier_result_exceptions', 'TRUNCATE') AS t, has_table_privilege('lsc_app', 'carrier_result_exceptions', 'UPDATE') AS u, has_column_privilege('lsc_app', 'carrier_result_exceptions', 'status', 'UPDATE') AS cu, has_table_privilege('lsc_app', 'carrier_result_exceptions', 'INSERT') AS i")).rows[0];
    expect(priv).toEqual({ d: false, t: false, u: false, cu: false, i: true });
  });
});
