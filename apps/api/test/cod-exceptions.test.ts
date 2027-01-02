import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { CheckPostSubmissionChange, CheckPostSubmissionChangeForTenant, CreateShipment } from '../src/modules/shipping/application/tracking';
import { buildHandlers } from '../src/worker-handlers';
import { insertCarrierRow } from './support/carrier-rows';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { addShopMember, createWorld, type World } from './support/world';

const PDF = { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4\n% ảnh chụp cổng của hãng\n').toString('base64') };

interface Item {
  id: string;
  place: 'CARRIER_ROW' | 'PARCEL';
  kind: string;
  status: string;
  orderId: string;
  liveCod: string | null;
  codSent: string;
  codAccepted: string | null;
  closing: { reason: string; liveCod: string | null; hasEvidence: boolean } | null;
}

/**
 * Step 13.F (ADR-016 N-2, OD-4; docs/phase-13/STEP_13F_PLAN.md §2.2, §8): an exception about the COD of a sent order is closed by a person with a
 * reason and a file, and comes back when the values change. ONE-60 … ONE-63, ONE-77. The COD of the order is 300,000; `pay` lowers
 * it, a verified reversal raises it again.
 */
describe('exceptions about the COD (13.F)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let finance: string;
  let socialId: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'codx');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    finance = (await login(h, await addShopMember(admin, world.a.id, 'finance', ['finance_reviewer']), world.a.slug)).accessToken;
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
  const check = (s: Scenario) => h.app.get(CheckPostSubmissionChange).execute(actor(), s.orders.deposit);
  const sweep = () => buildHandlers(h.app)['shipping.cod_sweep']!({ id: randomUUID(), tenantId: world.a.id, topic: 'shipping.cod_sweep', payload: {} } as never);

  const row = (s: Scenario, status = 'SUCCEEDED', accepted = '300000') =>
    insertCarrierRow(admin, { versionId: s.versionId, approvalItemId: s.deposit.id, staffId: world.a.staff.id, accountId }, status, status === 'SUCCEEDED' ? { codAccepted: accepted, waybill: `GHN${randomUUID().slice(0, 10)}`, ...(accepted === '300000' ? {} : { exceptionCode: 'CARRIER_COD_MISMATCH' as const }) } : { uncertain: true });
  /** A sent order with its parcel. */
  const sent = async (accepted = '300000') => {
    const s = await scenario();
    const resultId = await row(s, 'SUCCEEDED', accepted);
    return { s, resultId, shipmentId: (await h.app.get(CreateShipment).execute(actor(), resultId))!.id };
  };
  const pay = async (s: Scenario, amount: string) => {
    const r = await h.http().post(`/orders/${s.orders.deposit}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const id = (r.body as { transaction: { id: string } }).transaction.id;
    expect((await h.http().post(`/payments/${id}/verify`).set(bearer(owner)).send({ evidenceRef: 'sk#1' })).status).toBe(200);
    return id;
  };
  const takeBack = async (payment: string, amount: string) => {
    const r = await h.http().post(`/payments/${payment}/refunds`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ type: 'REVERSAL', amount, method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'ghi nhầm' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await h.http().post(`/payments/${(r.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(finance)).send({ evidenceRef: 'sk#2' })).status).toBe(200);
  };

  const list = async (status: 'OPEN' | 'RESOLVED', s: Scenario, token = owner) => {
    const all: Item[] = [];
    let cursor = '';
    do {
      const r = await h.http().get(`/cod-exceptions?status=${status}&limit=50${cursor && `&cursor=${encodeURIComponent(cursor)}`}`).set(bearer(token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      all.push(...(r.body.items as Item[]));
      cursor = (r.body as { nextCursor: string | null }).nextCursor ?? '';
    } while (cursor);
    return all.filter((x) => x.orderId === s.orders.deposit);
  };
  const open = (s: Scenario) => list('OPEN', s);
  const close = (id: string, liveCod: string | null, over: Record<string, unknown> = {}, token = owner) =>
    h.http().post(`/cod-exceptions/${id}/closing`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ liveCod, reason: 'đã sửa COD trên cổng của hãng', evidence: PDF, ...over });
  const closeOpen = async (s: Scenario, live: string) => {
    const [x, ...more] = await open(s);
    expect(more).toEqual([]);
    const r = await close(x!.id, live);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return x!;
  };
  const audits = async (action: string, entityId: string) => (await admin.query<{ data: Record<string, unknown>; actor_user_id: string | null }>('SELECT data, actor_user_id FROM audit_logs WHERE tenant_id = $1 AND action = $2 AND entity_id = $3 ORDER BY seq', [world.a.id, action, entityId])).rows;

  const submit = async (s: Scenario) => h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId: s.deposit.id, shippingAccountId: accountId });
  /** The worker for the event of the success as the code itself wrote it. An event made by the test would hide what is missing in the real one. */
  const succeed = async (s: Scenario) => {
    const { rows } = await admin.query<{ id: string; payload: Record<string, unknown> }>(
      "SELECT o.id, o.payload FROM outbox_events o JOIN carrier_batch_results r ON r.id = (o.payload->>'resultId')::uuid WHERE o.tenant_id = $1 AND o.topic = 'carrier.item_succeeded' AND r.order_id = $2",
      [world.a.id, s.orders.deposit],
    );
    expect(rows).toHaveLength(1);
    await buildHandlers(h.app)['carrier.item_succeeded']!({ id: rows[0]!.id, tenantId: world.a.id, topic: 'carrier.item_succeeded', payload: rows[0]!.payload } as never);
  };
  const CHANGED = { place: 'PARCEL', kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', liveCod: '200000', codSent: '300000', codAccepted: '300000' };

  it('ONE-60 every success leads to the check, not only a late one: after a sending and after an import of the result file', async () => {
    const sentByApi = await scenario();
    expect(await submit(sentByApi)).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '300000' });
    await pay(sentByApi, '100000');
    await succeed(sentByApi);
    expect(await open(sentByApi)).toMatchObject([CHANGED]);

    const imported = await scenario();
    const ref = (await admin.query<{ r: string }>('SELECT order_ref AS r FROM order_export_items WHERE version_id = $1 AND order_id = $2', [imported.versionId, imported.orders.deposit])).rows[0]!.r;
    const csv = ['Ma don hang,Ma van don,Tien thu ho (COD)', `${ref},VTP${randomUUID().replace(/-/g, '').slice(0, 10)},300000`].join('\n');
    const r = await h.http().post(`/export-versions/${imported.versionId}/carrier-results/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'VTP', filename: 'kq.csv', csv });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    await pay(imported, '100000');
    await succeed(imported);
    expect(await open(imported)).toMatchObject([CHANGED]);
  });

  it('ONE-60 an exception that was closed while nobody knew what the carrier has comes back when a lookup finds the old COD', async () => {
    const s = await scenario();
    await h.http().post(`/shipping-accounts/${accountId}/simulator/faults`).set(bearer(owner)).send({ faults: ['TIMEOUT_AFTER_CREATE'] });
    expect(await submit(s)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    await pay(s, '100000');
    expect(await check(s)).toEqual({ opened: 1 });
    expect(await closeOpen(s, '200000')).toMatchObject({ place: 'CARRIER_ROW', codAccepted: null });
    expect(await check(s)).toEqual({ opened: 0 });
    expect(await submit(s)).toMatchObject({ outcome: 'SUCCEEDED', codAccepted: '300000' }); // looked up, not sent again
    await succeed(s);
    expect(await open(s)).toMatchObject([CHANGED]);
  });

  it('ONE-60 an exception that was opened on the row is the same one after the parcel exists; closed on the row, it counts for the parcel', async () => {
    const s = await scenario();
    const resultId = await row(s);
    const payment = await pay(s, '100000');
    expect(await check(s)).toEqual({ opened: 1 });
    await h.app.get(CreateShipment).execute(actor(), resultId);
    expect(await check(s)).toEqual({ opened: 0 });
    expect(await closeOpen(s, '200000')).toMatchObject({ place: 'CARRIER_ROW' });
    expect(await check(s)).toEqual({ opened: 0 }); // the values of the closing
    await takeBack(payment, '50000');
    expect(await check(s)).toEqual({ opened: 1 });
    expect(await open(s)).toMatchObject([{ place: 'PARCEL', liveCod: '250000' }]);
  });

  it('ONE-60 a carrier that accepted another COD opens one exception, not two', async () => {
    const { s } = await sent('250000');
    expect(await check(s)).toEqual({ opened: 0 });
    expect(await open(s)).toMatchObject([{ kind: 'CARRIER_COD_MISMATCH', liveCod: '300000', codSent: '300000', codAccepted: '250000' }]);
    await closeOpen(s, '300000');
    expect(await check(s)).toEqual({ opened: 0 }); // it was closed for these values
    await pay(s, '100000');
    expect(await check(s)).toEqual({ opened: 1 });
  });

  it('ONE-61 the sweep finds what a lost event left: one exception, once, also when two sweeps run at the same moment', async () => {
    const { s } = await sent();
    await pay(s, '100000'); // its event is never handled
    await Promise.all([sweep(), sweep()]);
    expect(await open(s)).toHaveLength(1);
    await sweep();
    expect(await open(s)).toHaveLength(1);
  });

  it('ONE-61 an order whose parcel ended more than 30 days ago is left out, one that ended yesterday is not; a check of one order still looks at both', async () => {
    const old = await sent();
    const fresh = await sent();
    for (const [x, days] of [[old, 31], [fresh, 1]] as const) {
      await pay(x.s, '100000');
      await admin.query("UPDATE shipments SET status = 'PICKED_UP' WHERE id = $1", [x.shipmentId]);
      for (const status of ['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED']) await admin.query('UPDATE shipments SET status = $2, updated_at = now() - make_interval(days => $3) WHERE id = $1', [x.shipmentId, status, days]);
    }
    await sweep();
    expect([(await open(old.s)).length, (await open(fresh.s)).length]).toEqual([0, 1]);
    expect(await check(old.s)).toEqual({ opened: 1 });
  });

  it('ONE-61 one order whose check fails does not stop the others; the failure is not hidden', async () => {
    const pair = [await sent(), await sent()].sort((x, y) => (x.s.orders.deposit < y.s.orders.deposit ? -1 : 1));
    for (const { s } of pair) await pay(s, '100000');
    const gate = h.app.get(SubmissionGate);
    const original = gate.liveMoney.bind(gate);
    Object.defineProperty(gate, 'liveMoney', { configurable: true, value: (...args: Parameters<typeof original>) => (args[2] === pair[0]!.s.orders.deposit ? Promise.reject(new Error('broken order')) : original(...args)) });
    try {
      await expect(sweep()).rejects.toThrow('broken order');
    } finally {
      Reflect.deleteProperty(gate, 'liveMoney');
    }
    expect([(await open(pair[0]!.s)).length, (await open(pair[1]!.s)).length]).toEqual([0, 1]);
  });

  it('ONE-62 one is open at a time, and its values are brought up to date; nobody but a person closes it', async () => {
    const { s, shipmentId } = await sent();
    const payment = await pay(s, '100000');
    expect(await check(s)).toEqual({ opened: 1 });
    await pay(s, '50000');
    expect(await check(s)).toEqual({ opened: 0 });
    const [x, ...more] = await open(s);
    expect(more).toEqual([]);
    expect(x).toMatchObject({ liveCod: '150000' });
    expect((await admin.query("SELECT detail->>'liveFinalCod' AS live FROM shipment_exceptions WHERE id = $1", [x!.id])).rows).toEqual([{ live: '150000' }]);
    expect((await audits('shipping.cod_exception_updated', x!.id)).map((a) => a.data)).toEqual([expect.objectContaining({ from: '200000', to: '150000' })]);
    expect(await check(s)).toEqual({ opened: 0 }); // nothing new: no second entry
    expect(await audits('shipping.cod_exception_updated', x!.id)).toHaveLength(1);
    await takeBack(payment, '100000');
    await pay(s, '50000'); // 150,000 + 100,000 - 50,000 = 200,000
    await check(s);
    expect(await open(s)).toHaveLength(1);
    expect((await admin.query('SELECT count(*)::int AS n FROM shipment_exceptions WHERE shipment_id = $1', [shipmentId])).rows).toEqual([{ n: 1 }]);
  });

  it('ONE-62 closing stores the reason, the file, the three amounts, the person and the time; the file can be read again, and every reading is audited', async () => {
    const { s } = await sent();
    await pay(s, '100000');
    await check(s);
    const x = await closeOpen(s, '200000');
    expect(await open(s)).toEqual([]);
    const [closed] = await list('RESOLVED', s);
    expect(closed).toMatchObject({ id: x.id, status: 'RESOLVED', closing: { reason: 'đã sửa COD trên cổng của hãng', liveCod: '200000', hasEvidence: true } });
    expect((await admin.query('SELECT status, resolved_by, closed_live_cod::text AS live, closed_cod_sent::text AS sent, closed_cod_accepted::text AS accepted FROM shipment_exceptions WHERE id = $1', [x.id])).rows).toEqual([
      { status: 'RESOLVED', resolved_by: world.a.owner.id, live: '200000', sent: '300000', accepted: '300000' },
    ]);
    const [a] = await audits('shipping.cod_exception_closed', x.id);
    expect(a).toMatchObject({ actor_user_id: world.a.owner.id, data: { kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', liveCod: '200000', codSent: '300000', codAccepted: '300000' } });
    const file = await h.http().get(`/cod-exceptions/${x.id}/evidence`).set(bearer(owner)).buffer(true);
    expect([file.status, file.headers['content-type'], file.headers['content-disposition']]).toEqual([200, 'application/pdf', expect.stringMatching(/^attachment/)]);
    expect((await h.http().get(`/cod-exceptions/${x.id}/evidence`).set(bearer(staff))).status).toBe(403);
    expect(await audits('shipping.cod_evidence_read', x.id)).toHaveLength(1);
  });

  it('ONE-62 a closing is refused without a file, without a reason, with contact data, without the right, for another shop, for an old live COD, and twice; nothing is closed by it', async () => {
    const { s } = await sent();
    await pay(s, '100000');
    await check(s);
    const { id } = (await open(s))[0]!;
    const refused = async (r: PromiseLike<{ status: number; body: { code?: string } }>) => {
      const { status, body } = await r;
      return [status, body.code];
    };
    expect(await refused(close(id, '200000', { evidence: undefined }))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await refused(close(id, '200000', { reason: '  ' }))).toEqual([400, 'VALIDATION_FAILED']);
    expect(await refused(close(id, '200000', { reason: 'gọi 0912345678' }))).toEqual([400, 'CONTACT_DATA_IN_NOTE']);
    expect(await refused(close(id, '200000', { evidence: { contentType: 'image/png', base64: PDF.base64 } }))).toEqual([400, 'EVIDENCE_TYPE_MISMATCH']);
    expect(await refused(close(id, '200000', {}, staff))).toEqual([403, 'FORBIDDEN']);
    expect((await close(id, '200000', {}, (await login(h, world.b.owner, world.b.slug)).accessToken)).status).toBe(404);
    const stale = await close(id, '300000');
    expect([stale.status, stale.body.code, stale.body.meta]).toEqual([409, 'COD_CHANGED', { liveCod: '200000' }]);
    expect(await refused(h.http().post(`/shipment-exceptions/${id}/resolve`).set(bearer(owner)).send({ resolution: 'chỉ ghi chữ' }))).toEqual([409, 'COD_EXCEPTION_NEEDS_EVIDENCE']);
    expect(await open(s)).toHaveLength(1);
    expect((await close(id, '200000')).status).toBe(201);
    expect(await refused(close(id, '200000'))).toEqual([409, 'EXCEPTION_ALREADY_RESOLVED']);
  });

  it('ONE-62 A, B, A with a closing at each gives three exceptions; the same values never open one again, also not in the sweep', async () => {
    const { s } = await sent();
    const payment = await pay(s, '100000');
    for (const step of [
      { live: '200000', then: () => pay(s, '50000') },
      { live: '150000', then: () => takeBack(payment, '50000') },
      { live: '200000', then: () => Promise.resolve() },
    ]) {
      expect(await check(s), step.live).toEqual({ opened: 1 });
      await closeOpen(s, step.live);
      expect(await check(s)).toEqual({ opened: 0 });
      await sweep();
      expect(await open(s)).toEqual([]);
      await step.then();
    }
    expect(await list('RESOLVED', s)).toHaveLength(3);
  });

  it('ONE-62 back to the COD that was sent opens again: the carrier may have been told the other one', async () => {
    const { s } = await sent();
    const payment = await pay(s, '100000');
    await check(s);
    await closeOpen(s, '200000');
    await takeBack(payment, '100000');
    expect(await check(s)).toEqual({ opened: 1 });
    expect(await open(s)).toMatchObject([{ liveCod: '300000', codSent: '300000', codAccepted: '300000' }]);
  });

  it('ONE-62 the database refuses a second open one, a closing without file or values, and any change of a closed one', async () => {
    const { s, shipmentId } = await sent();
    await pay(s, '100000');
    await check(s);
    const { id } = (await open(s))[0]!;
    const set = (sql: string) => admin.query(`UPDATE shipment_exceptions SET ${sql} WHERE id = $1`, [id]);
    await expect(admin.query("INSERT INTO shipment_exceptions (tenant_id, shipment_id, kind, detail, dedupe_key) VALUES ($1, $2, 'POST_SUBMISSION_FINANCIAL_CHANGE', '{}', 'x')", [world.a.id, shipmentId])).rejects.toMatchObject({ code: '23505' });
    const text = `status = 'RESOLVED', resolution = 'x', resolved_by = '${world.a.owner.id}', resolved_at = now()`;
    await expect(set(text)).rejects.toMatchObject({ code: '23000' });
    await expect(set(`${text}, closed_cod_sent = 300000`)).rejects.toMatchObject({ code: '23000' });
    await expect(set("closed_live_cod = 1")).rejects.toMatchObject({ code: '23000' }); // values of a closing belong to a closing
    await expect(set("kind = 'CARRIER_COD_MISMATCH'")).rejects.toMatchObject({ code: '23000' });
    expect((await close(id, '200000')).status).toBe(201);
    for (const sql of ["resolution = 'khác'", "status = 'OPEN', resolution = NULL, resolved_by = NULL, resolved_at = NULL", 'closed_live_cod = 300000', "detail = '{}'"]) await expect(set(sql), sql).rejects.toMatchObject({ code: '23000' });
  });

  it('ONE-63 a payment that needs review while the COD is right: no exception, one audit entry for the event, and the order on the list as long as it lasts', async () => {
    const { s } = await sent();
    const reviews = async () => ((await h.http().get('/cod-exceptions/payment-reviews').set(bearer(owner))).body.items as { orderId: string; paymentStatus: string }[]).filter((x) => x.orderId === s.orders.deposit);
    expect(await reviews()).toEqual([]);
    const r = await h.http().post(`/orders/${s.orders.deposit}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount: '100000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
    const recorded = buildHandlers(h.app)['payment.recorded']!;
    await recorded({ id: randomUUID(), tenantId: world.a.id, topic: 'payment.recorded', payload: { orderId: s.orders.deposit } } as never);
    expect(await open(s)).toEqual([]);
    expect(await reviews()).toEqual([expect.objectContaining({ paymentStatus: 'PAYMENT_REVIEW_REQUIRED' })]);
    const entries = () => audits('order.payment_review_after_sending', s.orders.deposit);
    expect((await entries()).map((a) => a.data)).toEqual([{ paymentStatus: 'PAYMENT_REVIEW_REQUIRED', liveFinalCod: '300000' }]);
    await sweep();
    await h.app.get(CheckPostSubmissionChangeForTenant).execute(actor()); // as after a new policy
    expect(await entries()).toHaveLength(1);
    expect((await h.http().post(`/payments/${(r.body as { transaction: { id: string } }).transaction.id}/reject`).set(bearer(owner)).send({ reason: 'không thấy tiền về' })).status).toBe(200);
    expect(await reviews()).toEqual([]);
  });

  it('ONE-77 a closing and a check at the same moment, in both orders: the check waits for the closing and opens nothing for its values; the closing waits for the check', async () => {
    const { s } = await sent();
    await pay(s, '100000');
    await check(s);
    const gate = h.app.get(SubmissionGate);
    const { id } = (await open(s))[0]!;
    const closing = holdNext(gate, 'lockOrderExclusive', (args) => args[1] === s.orders.deposit);
    const done = close(id, '200000').then((r) => r.status);
    const pid = await closing.pid;
    const checking = check(s);
    await lockProbe(admin).waitsFor(pid);
    closing.release();
    expect([await done, await checking]).toEqual([201, { opened: 0 }]);

    await pay(s, '50000');
    const first = holdNext(gate, 'lockOrderExclusive', (args) => args[1] === s.orders.deposit);
    const opening = check(s);
    const holder = await first.pid;
    await expect(admin.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE NOWAIT', [s.orders.deposit])).rejects.toMatchObject({ code: '55P03' });
    const paying = pay(s, '10000');
    await lockProbe(admin).waitsFor(holder); // a payment waits for the check, so that the check has one state of the order
    first.release();
    expect(await opening).toEqual({ opened: 1 });
    await paying;
    expect((await close((await open(s))[0]!.id, '150000')).body).toMatchObject({ code: 'COD_CHANGED', meta: { liveCod: '140000' } });
  });

  it('ONE-77 two checks at the same moment, and the parcel that is made between them: one exception, on the row', async () => {
    const s = await scenario();
    const resultId = await row(s);
    await pay(s, '100000');
    const gate = h.app.get(SubmissionGate);
    const first = holdNext(gate, 'lockOrderExclusive', (args) => args[1] === s.orders.deposit);
    const checking = check(s);
    const holder = await first.pid;
    // The parcel, and a check that would find it: both wait until the first check has written its exception.
    const parcel = h.app.get(CreateShipment).execute(actor(), resultId);
    await lockProbe(admin).waitsFor(holder);
    const second = check(s);
    first.release();
    expect([await checking, await second]).toEqual([{ opened: 1 }, { opened: 0 }]);
    await parcel;
    expect(await check(s)).toEqual({ opened: 0 });
    expect(await open(s)).toMatchObject([{ place: 'CARRIER_ROW' }]);
  });
});
