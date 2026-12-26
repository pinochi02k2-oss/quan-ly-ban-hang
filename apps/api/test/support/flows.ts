import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect } from 'vitest';
import { OpenApprovalRequest } from '../../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../../src/modules/exports/application/files';
import { CreateBatchForRun } from '../../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../../src/modules/live/application/consolidation';
import { bearer, type Harness } from './harness';

type ScenarioShop = { tenantId: string; owner: string; staff: string; socialAccountId: string; beforeEnd?: (live: string) => Promise<void> };

/**
 * Shared Phase 7–8 flow: a livestream with three customers (fully paid and deposit with addresses, unpaid
 * without), ended and consolidated; v1 with its files and an open approval request. Everything goes through the
 * public API or the same use cases the outbox worker runs. `beforeEnd` runs just before the livestream ends.
 */
export async function pendingScenario(h: Harness, admin: pg.Pool, p: ScenarioShop) {
  const actor = { tenantId: p.tenantId, userId: null };
  const sfx = randomUUID().slice(0, 6);
  const product = (await h.http().post('/products').set(bearer(p.owner)).send({ name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
  const live = ((await h.http().post('/livestreams').set(bearer(p.owner)).send({ socialAccountId: p.socialAccountId, title: `Live ${sfx}` })).body as { id: string }).id;
  await h.http().post(`/livestreams/${live}/items`).set(bearer(p.owner)).send({ liveCode: 'A12', productId: product.id });
  await h.http().post(`/livestreams/${live}/start`).set(bearer(p.owner));
  await h
    .http()
    .post(`/livestreams/${live}/comments/import`)
    .set(bearer(p.owner))
    .set('Idempotency-Key', randomUUID())
    .send({ comments: ['paid', 'deposit', 'unpaid'].map((a, i) => ({ platformCommentId: `${a}-${live}`, authorPlatformId: `${a}-${sfx}`, authorName: a, text: 'A12', platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) });
  const orderOf = async (author: string) =>
    (
      await admin.query<{ id: string; customer_id: string }>(
        'SELECT DISTINCT o.id, o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE o.livestream_id = $1 AND lc.author_platform_id = $2',
        [live, author],
      )
    ).rows[0]!;
  const pay = async (orderId: string, amount: string, purpose: string) => {
    const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(p.staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose, occurredAt: new Date().toISOString() });
    await h.http().post(`/payments/${(r.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(p.owner)).send({ evidenceRef: 'sk#1' });
  };
  const paid = await orderOf(`paid-${sfx}`);
  const deposit = await orderOf(`deposit-${sfx}`);
  const unpaid = await orderOf(`unpaid-${sfx}`);
  for (const o of [paid, deposit]) {
    const addr = (await h.http().post(`/customers/${o.customer_id}/addresses`).set(bearer(p.owner)).send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' })).body as { id: string };
    const v = ((await h.http().get(`/orders/${o.id}`).set(bearer(p.owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${o.id}`).set(bearer(p.owner)).set('If-Match', `"${v}"`).send({ addressId: addr.id });
  }
  await pay(paid.id, '500000', 'FULL');
  await pay(deposit.id, '200000', 'DEPOSIT');
  await p.beforeEnd?.(live);
  await h.http().post(`/livestreams/${live}/end`).set(bearer(p.owner));
  const run = await h.app.get(ConsolidateLivestream).execute(actor, live, 'LIVESTREAM_ENDED');
  const { batch } = await h.app.get(CreateBatchForRun).execute(actor, { runId: run.id, livestreamId: live });
  const versionId = batch.currentVersionId!;
  await h.app.get(GenerateExportFiles).execute(actor, versionId);
  await h.app.get(OpenApprovalRequest).execute(actor, versionId);
  return { live, versionId, batchId: batch.id, orders: { paid: paid.id, deposit: deposit.id, unpaid: unpaid.id }, pay };
}

/** The owner gives a member the role for confirming orders by hand (step 5 of 11.D). Without it nobody can, not even the owner. */
export async function letConfirm(h: Harness, owner: string, membershipId: string): Promise<void> {
  const r = await h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role: 'order_confirmer', reason: 'phụ trách xác nhận đơn' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

/** For `beforeEnd`: 30,000 on every order of the livestream. Who pays it is up to the policy `shipping_fee`, so a policy can then change a COD. */
export const shippingFeeOnEveryOrder = (h: Harness, admin: pg.Pool, owner: string) => async (live: string) => {
  for (const o of (await admin.query<{ id: string; version: number }>('SELECT id, version FROM orders WHERE livestream_id = $1', [live])).rows)
    expect((await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', `"${o.version}"`).send({ shippingFee: '30000' })).status).toBe(200);
};

/** For `beforeEnd`: an address for every order of the livestream that has none, so that all three can be approved. */
export const addressOnEveryOrder = (h: Harness, admin: pg.Pool, owner: string) => async (live: string) => {
  for (const o of (await admin.query<{ id: string; customer: string; version: number }>('SELECT id, customer_id AS customer, version FROM orders WHERE livestream_id = $1 AND ship_address_enc IS NULL', [live])).rows) {
    const address = await h.http().post(`/customers/${o.customer}/addresses`).set(bearer(owner)).send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' });
    expect((await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', `"${o.version}"`).send({ addressId: (address.body as { id: string }).id })).status).toBe(200);
  }
};

/** The owner's decision on a version as it is now, through the API. */
export async function approveAll(h: Harness, owner: string, versionId: string) {
  const hash = ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { contentHash: string }).contentHash;
  return h.http().post(`/export-versions/${versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: hash });
}

/** pendingScenario, approved by the owner with APPROVE_ALL (the unpaid order is rejected as ineligible). */
export async function approvedScenario(h: Harness, admin: pg.Pool, p: ScenarioShop) {
  const s = await pendingScenario(h, admin, p);
  const d = await approveAll(h, p.owner, s.versionId);
  expect(d.status, JSON.stringify(d.body)).toBe(201);
  const items = d.body.items as { id: string; orderId: string; outcome: string; exportItemId: string }[];
  const by = (orderId: string) => items.find((i) => i.orderId === orderId)!;
  return { ...s, decisionId: d.body.decision.id as string, paid: by(s.orders.paid), deposit: by(s.orders.deposit), unpaid: by(s.orders.unpaid) };
}

/** Dispatches an approved version to a (simulated) shipping account. The result runs its jobs as the worker would, each until the carrier has answered. */
export async function startDispatch(h: Harness, admin: pg.Pool, p: { tenantId: string; owner: string; shippingAccountId: string }, versionId: string): Promise<() => Promise<void>> {
  const { MAX_TRIES, ProcessDispatchItem, RetryLaterError } = await import('../../src/modules/shipping/application/dispatch');
  const d = await h.http().post(`/export-versions/${versionId}/dispatch`).set(bearer(p.owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: p.shippingAccountId });
  expect(d.status, JSON.stringify(d.body)).toBe(202);
  const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2", [p.tenantId, d.body.dispatchId])).rows;
  return async () => {
    for (const j of jobs) {
      for (let i = 0; i <= MAX_TRIES; i++) {
        try {
          await h.app.get(ProcessDispatchItem).execute(p.tenantId, j.payload.dispatchItemId);
          break;
        } catch (e) {
          if (!(e instanceof RetryLaterError)) throw e;
        }
      }
    }
  };
}

/**
 * approvedScenario, then dispatched to a (simulated) shipping account and the jobs drained as the worker
 * would, then shipments created by the carrier.item_succeeded consumer. Returns the two shipment ids.
 */
export async function shippedScenario(h: Harness, admin: pg.Pool, p: { tenantId: string; owner: string; staff: string; socialAccountId: string; shippingAccountId: string }) {
  const { CreateShipment } = await import('../../src/modules/shipping/application/tracking');
  const s = await approvedScenario(h, admin, p);
  await (await startDispatch(h, admin, p, s.versionId))();
  const results = (await admin.query<{ id: string; approval_item_id: string }>('SELECT id, approval_item_id FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rows;
  for (const r of results) await h.app.get(CreateShipment).execute({ tenantId: p.tenantId, userId: null }, r.id);
  const shipmentOf = async (approvalItemId: string) => {
    const rid = results.find((r) => r.approval_item_id === approvalItemId)!.id;
    return (await admin.query<{ id: string; waybill: string }>('SELECT id, waybill FROM shipments WHERE result_id = $1', [rid])).rows[0]!;
  };
  return { s, paid: await shipmentOf(s.paid.id), deposit: await shipmentOf(s.deposit.id) };
}

/** Moves a simulated shipment to DELIVERED through the simulator's feed and a poll. */
export async function deliver(h: Harness, p: { owner: string; shippingAccountId: string }, shipment: { id: string; waybill: string }) {
  const base = Date.UTC(2026, 10, 28, 2, 0);
  for (const [n, raw] of ['sim.picked_up', 'sim.in_transit', 'sim.out_for_delivery', 'sim.delivered'].entries()) {
    const r = await h.http().post(`/shipping-accounts/${p.shippingAccountId}/simulator/tracking`).set(bearer(p.owner)).send({ waybill: shipment.waybill, rawStatus: raw, occurredAt: new Date(base + n * 60_000).toISOString() });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  const done = await h.http().post(`/shipments/${shipment.id}/refresh`).set(bearer(p.owner));
  expect(done.body.status).toBe('DELIVERED');
}
