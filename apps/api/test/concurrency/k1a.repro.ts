import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../../src/modules/shipping/application/submit-approved-item';
import { clientOrderCode } from '../../src/modules/shipping/domain/carrier';
import type { SimulatedCarrier } from '../../src/modules/shipping/infrastructure/simulated-carrier';
import { assertTemporaryDatabase, auditChainOk, report, runTag, Session, taggedHarness, track, waitBlocked } from '../support/concurrency';
import { approvedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/**
 * K1a (TF-1), R and I only: worker A holds a submission whose carrier call is still running when its
 * lease is expired; worker B takes the row over and records an outcome; A then finishes and records its own.
 * The simulator's create is held by an uncommitted carrier_sim_orders row of S with the same client code
 * (unique index), so A really is inside the carrier call. The lease is expired by an admin UPDATE.
 */
describe('K1a a worker whose lease expired still records its result', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k1a');

  beforeAll(async () => {
    admin = adminPool();
    report('K1a', { database: await assertTemporaryDatabase(admin), tag });
    h = await createHarness();
    t1 = await taggedHarness(`${tag}-T1`);
    t2 = await taggedHarness(`${tag}-T2`);
  });
  afterAll(async () => {
    await t2?.close();
    await t1?.close();
    await h?.close();
    await admin?.end();
  });

  it('K1a TF-1: A (lease expired) records SUCCEEDED over the FAILED_RETRYABLE that B recorded after taking the row', async () => {
    const world = await createWorld(admin, 'k1a');
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    const accRes = await h
      .http()
      .post('/shipping-accounts')
      .set(bearer(owner))
      .send({ carrierCode: 'GHTK', displayName: 'TEST GHTK simulated', simulated: true, pickup: { name: 'TEST Kho', phone: '0901234567', addressLine: '12 TEST', provinceCode: '01', wardCode: '00004' } });
    expect(accRes.status, JSON.stringify(accRes.body)).toBe(201);
    const account = accRes.body as ShippingAccountRow;
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const item = s.paid;
    const code = clientOrderCode(world.a.id, item.exportItemId);
    const actor = { tenantId: world.a.id, userId: world.a.owner.id };
    const simA = t1.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const simB = t2.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const rowState = async () =>
      (await admin.query<{ id: string; status: string; waybill: string | null; attempts: number; last_error_code: string | null; lease_active: boolean }>(
        'SELECT id, status, waybill, attempts, last_error_code, coalesce(lease_until > clock_timestamp(), false) AS lease_active FROM carrier_batch_results WHERE export_item_id = $1',
        [item.exportItemId],
      )).rows;

    const S = await Session.open(`${tag}-S`);
    let open = true;
    try {
      await S.query(
        'INSERT INTO carrier_sim_orders (tenant_id, shipping_account_id, client_order_code, waybill, cod_amount, draft_hash, is_simulated) VALUES ($1, $2, $3, $4, 0, $5, true)',
        [world.a.id, account.id, code, `SIMTESTK1A${String(randomInt(0, 10 ** 9)).padStart(9, '0')}`, randomBytes(32).toString('hex')],
      );
      const a = track('A', () => t1.app.get(SubmitApprovedItem).execute(actor, { approvalItemId: item.id, shippingAccountId: account.id }));
      const wA = await waitBlocked(admin, tag, `${tag}-T1`, `${tag}-S`);
      const afterA1 = await rowState();
      expect(afterA1).toHaveLength(1);
      expect(afterA1[0]!.status).toBe('REQUESTING');
      // The one approved write: lease_until of this test row only, on this run's temporary database.
      const upd = await admin.query("UPDATE carrier_batch_results SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1 AND tenant_id = $2 AND status = 'REQUESTING'", [afterA1[0]!.id, world.a.id]);
      expect(upd.rowCount).toBe(1);
      const afterExpire = await rowState();
      const b = await track('B', () => t2.app.get(SubmitApprovedItem).execute(actor, { approvalItemId: item.id, shippingAccountId: account.id }));
      const afterB = await rowState();
      await S.rollbackAndClose();
      open = false;
      const aDone = await a;
      const afterA2 = await rowState();
      const audit = (
        await admin.query<{ action: string; status: string | null; actor: string | null }>(
          "SELECT action, data->>'status' AS status, actor_user_id::text AS actor FROM audit_logs WHERE tenant_id = $1 AND entity_type = 'carrier_result' AND entity_id = $2 ORDER BY seq",
          [world.a.id, afterA1[0]!.id],
        )
      ).rows;
      const simOrders = (await admin.query<{ waybill: string }>('SELECT waybill FROM carrier_sim_orders WHERE shipping_account_id = $1 AND client_order_code = $2', [account.id, code])).rows;
      const inv = {
        audit: await auditChainOk(admin, world.a.id),
        simOrdersForCode: simOrders.length,
        rowWaybillIsTheSimOrder: simOrders.length === 1 && afterA2[0]!.waybill === simOrders[0]!.waybill,
        succeededRowsForItem: afterA2.filter((r) => r.status === 'SUCCEEDED').length,
        calls: { A: { ...simA.calls }, B: { ...simB.calls } },
      };
      const reproduced = b.ok && afterB[0]!.status !== 'REQUESTING' && aDone.ok && afterA2[0]!.status !== afterB[0]!.status;
      report('K1a', {
        aWaitsS: { pid: wA.waiter.pid, blockedBy: wA.waiter.blockedBy, query: wA.waiter.query, sPid: wA.blocker.pid },
        rows: { afterAStarted: afterA1, afterLeaseExpired: afterExpire, afterB: afterB, afterAFinished: afterA2 },
        outcomes: { A: aDone, B: b },
        auditOfRow: audit,
        verdict: reproduced ? 'R REPRODUCED (A overwrote the outcome B recorded after taking the row)' : 'INCONCLUSIVE',
        I: inv,
      });
      expect(inv.audit.ok).toBe(true);
      expect(inv.simOrdersForCode).toBe(1);
      expect(inv.succeededRowsForItem).toBeLessThanOrEqual(1);
      expect(reproduced).toBe(true);
    } finally {
      if (open) await S.rollbackAndClose().catch(() => undefined);
    }
  }, 120_000);
});
