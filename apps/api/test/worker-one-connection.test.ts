import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OutboxHandlers } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { InlineDispatcher, OutboxRelay } from '../src/modules/outbox/infrastructure/outbox-relay';
import { Db } from '../src/shared/infrastructure/db/db';
import { buildHandlers } from '../src/worker-handlers';
import { CANCELLED_THERE } from './support/changes';
import { within } from './support/connection-barrier';
import { approvedScenario } from './support/flows';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs } from './support/worker-logs';
import { addShopMember, createWorld, type World } from './support/world';

/**
 * WRK-28 (11.H.1, D-6): the worker's real handler table on a pool of ONE connection. A handler that opened a transaction
 * inside another one would wait for itself, so every topic must finish. The database is this file's own: outbox_claim()
 * takes the events of any tenant.
 */
describe('WRK-28 every handler finishes on one database connection', () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let one: Harness;
  let world: World;
  let logs: Awaited<ReturnType<typeof captureJobLogs>>;
  let handlers: OutboxHandlers;
  let relay: OutboxRelay;

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('oneconn');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'one');
    h = await createHarness({ databaseUrl: isolated.appUrl });
    one = await createHarness({ databaseUrl: isolated.appUrl });
    const db = one.app.get(Db);
    db.pool.options.max = 1;
    logs = await captureJobLogs();
    handlers = buildHandlers(one.app);
    relay = new OutboxRelay(db, new InlineDispatcher(db, handlers, { maxAttempts: 1, backoffSeconds: 0 }, logs.log), { log: logs.log });
  });
  afterAll(async () => {
    // A hanging handler never gives its connection back: end the server side first, so that closing cannot hang either.
    await admin?.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND usename = 'lsc_app' AND state = 'idle in transaction'");
    await one?.close();
    await h?.close();
    await admin?.end();
    await isolated?.drop();
  });

  const drain = async () => {
    const all = async () => {
      while ((await relay.runOnce()).claimed > 0);
    };
    expect(await within(90_000, all()), `last line: ${JSON.stringify(logs.lines().at(-1))}`).toBe('done');
    const bad = logs.lines().filter((l) => l.event !== 'job.completed');
    const stored = (await admin.query('SELECT topic, last_error FROM outbox_events WHERE last_error IS NOT NULL')).rows;
    expect({ bad, stored }).toEqual({ bad: [], stored: [] });
  };
  const enqueue = (topic: string, payload: Record<string, unknown> = {}) =>
    admin.query('INSERT INTO outbox_events (tenant_id, topic, payload) VALUES ($1, $2, $3)', [world.a.id, topic, JSON.stringify(payload)]);

  it('a shop from livestream to follow-up, the scheduled topics and every other topic', async () => {
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const post = (path: string, body: object = {}, token = owner) => h.http().post(path).set(bearer(token)).set('Idempotency-Key', randomUUID()).send(body);
    const social = (await post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string };
    const account = (
      await post('/shipping-accounts', {
        carrierCode: 'GHN',
        displayName: 'GHN mô phỏng',
        simulated: true,
        pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
      })
    ).body as { id: string };
    const policy = await post('/policies/followup/versions', {
      value: { enabled: true, triggerStatuses: ['AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY'], idleHours: 12, levelWaitsHours: [4, 6, 6] },
      reason: 'ba lần nhắc',
    });
    expect((await post(`/policy-versions/${(policy.body as { id: string }).id}/approve`)).status).toBe(200);

    // An approved version is dispatched; the first answer of the carrier is lost, so one row becomes UNKNOWN.
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: social.id });
    expect((await post(`/shipping-accounts/${account.id}/simulator/faults`, { faults: ['TIMEOUT_AFTER_CREATE'] })).status).toBeLessThan(300);
    const dispatched = await post(`/export-versions/${s.versionId}/dispatch`, { shippingAccountId: account.id });
    expect(dispatched.status, JSON.stringify(dispatched.body)).toBe(202);

    // A second livestream only ends here: its consolidation, export, files and approval request are the worker's work.
    const sfx = randomUUID().slice(0, 6);
    const product = (await post('/products', { name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await post('/livestreams', { socialAccountId: social.id, title: `Live ${sfx}` })).body as { id: string }).id;
    await post(`/livestreams/${live}/items`, { liveCode: 'A12', productId: product.id });
    await post(`/livestreams/${live}/start`);
    await post(`/livestreams/${live}/comments/import`, {
      comments: [{ platformCommentId: `c-${live}`, authorPlatformId: `a-${sfx}`, authorName: 'khách', text: 'A12', platformCreatedAt: new Date(Date.now() - 60_000).toISOString() }],
    });
    expect((await post(`/livestreams/${live}/end`)).status).toBeLessThan(300);
    await drain();
    const version = await admin.query('SELECT v.status FROM order_export_versions v JOIN order_export_batches b ON b.current_version_id = v.id WHERE b.livestream_id = $1', [live]);
    expect(version.rows).toEqual([{ status: 'PENDING_APPROVAL' }]);
    const results = async () => (await admin.query<{ status: string }>('SELECT status FROM carrier_batch_results WHERE version_id = $1 ORDER BY status', [s.versionId])).rows.map((r) => r.status);
    expect(await results()).toEqual(['SUCCEEDED', 'UNKNOWN_NEEDS_RECONCILIATION']);
    const shipment = (await admin.query<{ id: string; waybill: string }>('SELECT id, waybill FROM shipments WHERE tenant_id = $1', [world.a.id])).rows;
    expect(shipment).toHaveLength(1);

    // The scheduled topics. Their use cases count the errors of single rows and carry on, so the results are checked.
    for (const [i, rawStatus] of ['sim.picked_up', 'sim.in_transit', 'sim.at_hub'].entries()) {
      const occurredAt = new Date(Date.now() - 48 * 3_600_000 + i * 60_000).toISOString();
      expect((await post(`/shipping-accounts/${account.id}/simulator/tracking`, { waybill: shipment[0]!.waybill, rawStatus, occurredAt })).status).toBe(200);
    }
    one.clock.advance(5 * 60_000);
    await enqueue('carrier.lookups_due');
    await enqueue('tracking.poll');
    await drain();
    expect(await results()).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect((await admin.query('SELECT status FROM shipments WHERE id = $1', [shipment[0]!.id])).rows).toEqual([{ status: 'AT_DELIVERY_HUB' }]);
    for (const topic of ['followup.tick', 'privacy.retention', 'audit.anchor', 'shipping.cod_sweep']) await enqueue(topic);
    await drain();
    expect((await admin.query('SELECT status, level FROM shipment_followups WHERE shipment_id = $1', [shipment[0]!.id])).rows).toEqual([{ status: 'ACTIVE', level: 1 }]);

    // A change of the order that is on its way: whoever may decide is told about it, and then the person who asked.
    const approver = await addShopMember(admin, world.a.id, 'approver', ['shop_manager']);
    expect((await post(`/members/${approver.membershipId}/dedicated-roles/grant`, { role: 'order_change_approver', reason: 'phụ trách duyệt thay đổi' })).status).toBe(200);
    const second = (await login(h, approver, world.a.slug)).accessToken;
    const sent = (await admin.query<{ id: string; version: number }>('SELECT o.id, o.version FROM orders o JOIN shipments s ON s.order_id = o.id WHERE s.id = $1', [shipment[0]!.id])).rows[0]!;
    const asked = await post(`/orders/${sent.id}/change-requests`, { orderVersion: sent.version, reason: 'khách nhắn xin đổi', notes: 'Giao buổi tối' }, staff);
    expect(asked.status, JSON.stringify(asked.body)).toBe(201);
    await drain();
    expect((await post(`/order-change-requests/${(asked.body as { id: string }).id}/decision`, { decision: 'APPROVE' }, second)).status).toBe(200);
    await drain();
    expect((await admin.query("SELECT kind, recipient_user_id AS to FROM notifications WHERE tenant_id = $1 AND kind LIKE 'CHANGE\\_%' ORDER BY kind", [world.a.id])).rows).toEqual([
      { kind: 'CHANGE_REQUESTED', to: approver.id },
      { kind: 'CHANGE_REQUEST_DECIDED', to: world.a.staff.id },
    ]);

    // The other order is cancelled by request. When its money is back, the worker ends it and tells the person who asked.
    const fine = async (answer: Promise<{ status: number; body: unknown }>) => {
      const r = await answer;
      expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
      return r.body as { id: string; waitsFor: string | null };
    };
    const other = (await admin.query<{ id: string; version: number; payment: string; amount: string }>("SELECT o.id, o.version, p.id AS payment, p.amount::text FROM orders o JOIN shipments s ON s.order_id = o.id JOIN payment_transactions p ON p.order_id = o.id WHERE o.tenant_id = $1 AND s.id <> $2", [world.a.id, shipment[0]!.id])).rows[0]!;
    const cancel = await fine(post(`/orders/${other.id}/cancellation-requests`, { orderVersion: other.version, reason: 'khách không mua nữa' }, staff));
    await fine(post(`/order-change-requests/${cancel.id}/decision`, { decision: 'APPROVE' }, second));
    expect(await fine(post(`/order-change-requests/${cancel.id}/cancellation-outcomes`, CANCELLED_THERE, staff))).toMatchObject({ waitsFor: 'REFUND' });
    const finance = await addShopMember(admin, world.a.id, 'finance', ['finance_reviewer']);
    const refund = (await fine(post(`/payments/${other.payment}/refunds`, { amount: other.amount, method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'trả lại tiền cho khách' }))) as unknown as { transaction: { id: string } };
    await fine(post(`/payments/${refund.transaction.id}/verify`, { evidenceRef: 'uy-nhiem-chi#1' }, (await login(h, finance, world.a.slug)).accessToken));
    await drain();
    expect((await admin.query('SELECT o.status AS order, r.status AS request FROM orders o JOIN order_change_requests r ON r.order_id = o.id WHERE o.id = $1', [other.id])).rows).toEqual([{ order: 'CANCELLED', request: 'APPLIED' }]);
    expect((await admin.query("SELECT recipient_user_id AS to FROM notifications WHERE tenant_id = $1 AND kind = 'CHANGE_REQUEST_ENDED'", [world.a.id])).rows).toEqual([{ to: world.a.staff.id }]);

    // Topics the flow above does not produce. Ids that match nothing still run the use case's own transaction.
    const orderId = s.orders.paid;
    const nothing = { webhookEventId: randomUUID(), decisionId: randomUUID(), versionId: randomUUID() };
    const rest: Record<string, Record<string, unknown>> = {
      'order.created': { orderId },
      'order.confirmed': { orderId },
      'order.cancelled': { orderId },
      'payment.rejected': { orderId },
      'payment.refund_recorded': { orderId },
      'order.late_waybill_kept': { orderId },
      'order.hold_resolved': { orderId },
      'webhook.received': nothing,
      'approval.rejected': nothing,
      'approval.invalidated': nothing,
      'shipping.import_blocked': { warningId: randomUUID() },
      'shipping.import_possible': { warningId: randomUUID() },
      'followup.handed_to_staff': { followupId: randomUUID(), shipmentId: shipment[0]!.id, waybill: shipment[0]!.waybill, carrierCode: 'GHN', reason: 'NO_CHANNEL', level: 1 },
      'ai.review_decided': { reviewId: randomUUID(), task: 'extractOrderIntent', subjectType: 'live_comment', subjectId: randomUUID(), decision: 'ACCEPTED', decidedBy: world.a.owner.id },
    };
    // No-op handlers: listed, so that a handler that gains a use case later is not covered by accident.
    for (const topic of [
      'membership.roles_changed',
      'carrier.item_failed',
      'carrier.cod_mismatch',
      'carrier.exception_opened',
      'order.hold_opened',
      'carrier.absence_declaration_incident',
      'shipping.dispatch_completed',
      'message.sent',
      'shipment.exception_opened',
      'export.version_stale',
    ])
      rest[topic] = {};
    for (const [topic, payload] of Object.entries(rest)) await enqueue(topic, payload);
    await drain();

    const ran = new Set(logs.lines('job.completed').map((l) => String(l.topic)));
    expect(Object.keys(handlers).filter((t) => !ran.has(t))).toEqual([]);
    expect(one.app.get(Db).pool.totalCount).toBeLessThanOrEqual(1);
  }, 240_000);
});
