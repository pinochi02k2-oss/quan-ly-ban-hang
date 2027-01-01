import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect, vi } from 'vitest';
import type { OutboxEvent } from '../../src/modules/outbox/application/outbox-dispatcher.port';
import { CarrierAdapters, type ShippingAccountRow } from '../../src/modules/shipping/application/ports';
import type { SimulatedCarrier } from '../../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario } from './flows';
import { bearer, login, type Harness } from './harness';
import type { World } from './world';

/** Takes one event as the relay would, and no other. */
export async function claimEvent(admin: pg.Pool, id: string): Promise<OutboxEvent> {
  const r = await admin.query<OutboxEvent>(
    `UPDATE outbox_events SET status = 'processing', attempts = attempts + 1, locked_until = now() + interval '10 min' WHERE id = $1
     RETURNING id, tenant_id AS "tenantId", topic, payload, attempts, trace_id AS "traceId", replay_count AS "replay"`,
    [id],
  );
  return r.rows[0]!;
}

/** Shop A with a simulated carrier account, for tests that send an approved version. */
export async function carrierShop(h: Harness, admin: pg.Pool, world: World) {
  const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
  const post = (path: string, body: object) => h.http().post(path).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);
  const social = (await post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string };
  const account = (
    await post('/shipping-accounts', { carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
  ).body as ShippingAccountRow;
  const sim = h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;

  return {
    account,
    sim,
    post,
    approved: () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: social.id }),
    /** An approved version with its two `carrier.submit_item` events; nothing has run yet. */
    dispatched: async () => {
      const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: social.id });
      const d = await post(`/export-versions/${s.versionId}/dispatch`, { shippingAccountId: account.id });
      expect(d.status, JSON.stringify(d.body)).toBe(202);
      const { dispatchId } = d.body as { dispatchId: string };
      const events = (await admin.query<{ id: string }>("SELECT id FROM outbox_events WHERE topic = 'carrier.submit_item' AND payload->>'dispatchId' = $1 ORDER BY id", [dispatchId])).rows.map((r) => r.id);
      expect(events).toHaveLength(2);
      return { versionId: s.versionId, dispatchId, events: events as [string, string] };
    },
    /** Everything WRK-13 looks at: how the round and the version ended, and the rows at the carrier. */
    outcome: async (p: { versionId: string; dispatchId: string }) => {
      const one = async (text: string, id: string) => (await admin.query<Record<string, unknown>>(text, [id])).rows;
      return {
        version: (await one('SELECT status FROM order_export_versions WHERE id = $1', p.versionId))[0]!.status,
        round: (await one('SELECT succeeded_count AS succeeded, not_submitted_count AS "notSubmitted", completed_at IS NOT NULL AS ended FROM carrier_dispatches WHERE id = $1', p.dispatchId))[0],
        items: (await one('SELECT outcome FROM carrier_dispatch_items WHERE dispatch_id = $1', p.dispatchId)).map((r) => r.outcome),
        results: (await one('SELECT status FROM carrier_batch_results WHERE version_id = $1', p.versionId)).map((r) => r.status),
        roundEvents: (await one("SELECT id FROM outbox_events WHERE topic = 'shipping.dispatch_completed' AND payload->>'dispatchId' = $1", p.dispatchId)).length,
      };
    },
    /** The next call of createOrder waits at the carrier until `release`. */
    holdCreate: () => {
      let release!: () => void;
      let arrived!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const waiting = new Promise<void>((r) => (arrived = r));
      const original = sim.createOrder.bind(sim);
      const spy = vi.spyOn(sim, 'createOrder').mockImplementationOnce(async (...args) => {
        arrived();
        await gate;
        return original(...args);
      });
      return { waiting, release, restore: () => spy.mockRestore() };
    },
  };
}

/** What a round of two items looks like when both have a waybill and it ended once. */
export const BOTH_SUBMITTED = {
  version: 'SUBMITTED',
  round: { succeeded: 2, notSubmitted: 0, ended: true },
  items: ['SUCCEEDED', 'SUCCEEDED'],
  results: ['SUCCEEDED', 'SUCCEEDED'],
  roundEvents: 1,
};
