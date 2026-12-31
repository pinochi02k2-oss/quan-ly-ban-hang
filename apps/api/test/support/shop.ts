import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { expect } from 'vitest';
import type { PolicyKey } from '../../src/modules/policies/domain/policies';
import { CarrierAdapters, type ShippingAccountRow } from '../../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../../src/modules/shipping/infrastructure/simulated-carrier';
import { letConfirm } from './flows';
import { bearer, login, type Harness } from './harness';
import { createWorld } from './world';

/** What a decision answers with, as far as the tests look at it. */
export interface Decided {
  code?: string;
  meta?: Record<string, unknown>;
  decision: { id: string; resultingStatus: string; effectiveState: string };
  items: { id: string; orderId: string; exportItemId: string; outcome: string; reason: string | null }[];
}

/**
 * A shop for one test, with a simulated carrier and what is needed to decide about versions and to send orders. For tests that change
 * what holds for the whole shop (an approved policy cannot be taken back) or that damage it.
 */
export async function openShop(h: Harness, admin: pg.Pool, label: string) {
  const { a, bEntities } = await createWorld(admin, label);
  const owner = (await login(h, a.owner, a.slug)).accessToken;
  const staff = (await login(h, a.staff, a.slug)).accessToken;
  const created = async <T extends { id: string }>(path: string, body: object, token = owner) => {
    const r = await h.http().post(path).set(bearer(token)).set('Idempotency-Key', randomUUID()).send(body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as T;
  };
  const socialAccountId = (await created('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).id;
  const account = await created<ShippingAccountRow>('/shipping-accounts', {
    carrierCode: 'GHN',
    displayName: 'GHN mô phỏng',
    simulated: true,
    pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
  });
  const actor = { tenantId: a.id, userId: null };
  const approve = (id: string, token = owner) => h.http().post(`/policy-versions/${id}/approve`).set(bearer(token)).then((r) => r); // sent now
  /** An action of somebody on an order or one of its lines, as the screen sends it: with the version it shows. */
  const act = async (orderId: string, method: 'post' | 'patch', path: string, body: object = {}, token = owner) => {
    const { version } = (await admin.query<{ version: number }>('SELECT version FROM orders WHERE id = $1', [orderId])).rows[0]!;
    const r = await h.http()[method](path).set(bearer(token)).set('If-Match', `"${version}"`).send(body);
    expect(r.status, JSON.stringify(r.body)).toBeLessThan(300);
  };
  let staffMayConfirm: Promise<void> | undefined;
  const propose = async (key: PolicyKey, value: object) => (await created(`/policies/${key}/versions`, { value, reason: 'Theo quyết định của chủ shop' })).id;
  return {
    a,
    /** What another shop has, by kind. */
    others: bEntities,
    owner,
    staff,
    actor,
    account,
    created,
    propose,
    approve,
    activate: async (key: PolicyKey, value: object) => expect((await approve(await propose(key, value))).status).toBe(200),
    /** For the scenarios of `support/flows`. */
    seller: { tenantId: a.id, owner, staff, socialAccountId },
    hashOf: async (versionId: string) => ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { contentHash: string }).contentHash,
    /** The owner's decision; sent now. */
    decide: (versionId: string, contentHashSeen: string, decision: object = { decision: 'APPROVE_ALL' }, key: string = randomUUID()) =>
      h
        .http()
        .post(`/export-versions/${versionId}/approval-decisions`)
        .set(bearer(owner))
        .set('Idempotency-Key', key)
        .send({ ...decision, contentHashSeen })
        .then((r) => ({ status: r.status, body: r.body as Decided, replayed: r.headers['idempotent-replayed'] === 'true' })),
    act,
    /** Staff confirm an order by hand. The owner gives them the role before the first one. */
    confirmByHand: async (orderId: string) => {
      await (staffMayConfirm ??= letConfirm(h, owner, a.staff.membershipId));
      await act(orderId, 'post', `/orders/${orderId}/confirm`, {}, staff);
    },
    submit: (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute(actor, { approvalItemId, shippingAccountId: account.id }),
    calls: () => ({ ...(h.app.get(CarrierAdapters).for(account) as SimulatedCarrier).calls }),
    sent: async (approvalItemId: string) => (await admin.query<{ status: string; cod: string }>('SELECT status, cod_sent::text AS cod FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows,
    /** Everything a refused or failed call could have left behind. */
    written: async () =>
      (
        await admin.query<Record<string, unknown>>(
          `SELECT (SELECT string_agg(key || ' ' || version || ' ' || status, ', ' ORDER BY key, version) FROM automation_policies WHERE tenant_id = $1) AS policies,
                  (SELECT string_agg(version_no || ' ' || status, ', ' ORDER BY generated_at, version_no) FROM order_export_versions WHERE tenant_id = $1) AS versions,
                  (SELECT string_agg(status || ' ' || version || ' ' || content_version, ', ' ORDER BY id) FROM orders WHERE tenant_id = $1) AS orders,
                  (SELECT string_agg(status || ' ' || quantity, ', ' ORDER BY id) FROM order_items WHERE tenant_id = $1) AS lines,
                  (SELECT string_agg(status || ' ' || quantity, ', ' ORDER BY id) FROM stock_reservations WHERE tenant_id = $1) AS reservations,
                  (SELECT string_agg(status || ' ' || amount, ', ' ORDER BY id) FROM payment_transactions WHERE tenant_id = $1) AS payments,
                  (SELECT string_agg(parse_status, ', ' ORDER BY id) FROM live_comments WHERE tenant_id = $1) AS comments,
                  (SELECT sum(sellable_qty)::int FROM product_variants WHERE tenant_id = $1) AS stock,
                  (SELECT count(*)::int FROM customers WHERE tenant_id = $1) AS customers,
                  (SELECT string_agg(status || ' ' || version || ' ' || is_default, ', ' ORDER BY id) FROM customer_addresses WHERE tenant_id = $1) AS addresses,
                  (SELECT string_agg(status, ', ' ORDER BY id) FROM review_queue_items WHERE tenant_id = $1) AS reviews,
                  (SELECT string_agg(status, ', ' ORDER BY id) FROM order_approval_requests WHERE tenant_id = $1) AS requests,
                  (SELECT count(*)::int FROM approval_decisions WHERE tenant_id = $1) AS decisions,
                  (SELECT count(*)::int FROM approval_items WHERE tenant_id = $1) AS items,
                  (SELECT count(*)::int FROM carrier_batch_results WHERE tenant_id = $1) AS results,
                  (SELECT count(*)::int FROM outbox_events WHERE tenant_id = $1) AS events,
                  (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1) AS audit`,
          [a.id],
        )
      ).rows[0]!,
  };
}
