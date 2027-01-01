import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { OrderRepository } from '../src/modules/orders/application/ports';
import { CarrierResultRepository, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { CreateShipment } from '../src/modules/shipping/application/tracking';
import { parseResultCsv, ResultFileError } from '../src/modules/shipping/domain/result-import';
import { insertRequestWithoutParcel } from './support/change-request-rows';
import { approveAll, approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { createWorld, type World } from './support/world';

describe('carrier result file parsing (EXCEL §7, pure)', () => {
  it('headers are matched without accents or case; COD is optional and read as whole đồng; bad rows are listed', () => {
    const csv = '﻿Mã đơn hàng,Mã vận đơn,Tiền thu hộ (COD),Ghi chú\nABCDEF1234,VTP0001,"300.000",x\n,VTP0002,,\nABCDEF9999,?,1,\nABCDEF8888,VTP0003,abc,';
    expect(parseResultCsv(csv)).toEqual({
      rows: [{ lineNo: 2, orderRef: 'ABCDEF1234', waybill: 'VTP0001', codReported: '300000' }],
      invalid: [
        { lineNo: 3, orderRef: '', waybill: 'VTP0002', reason: 'ORDER_REF_INVALID' },
        { lineNo: 4, orderRef: 'ABCDEF9999', waybill: '?', reason: 'WAYBILL_INVALID' },
        { lineNo: 5, orderRef: 'ABCDEF8888', waybill: 'VTP0003', reason: 'COD_INVALID' },
      ],
    });
    expect(() => parseResultCsv('Ma don hang,Ghi chu\nA,B')).toThrow(ResultFileError);
    expect(() => parseResultCsv('Ma don hang,Ma van don\n')).toThrow(ResultFileError);
  });
});

interface ImportView {
  id: string;
  fileSha256: string;
  rowCount: number;
  matchedCount: number;
  reviewCount: number;
  rows: { lineNo: number; orderRef: string; waybill: string; outcome: string; resultId: string | null; detail: string | null }[];
}

describe('manual import of carrier results (8.5, EXP-12)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'imp');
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

  const scenario = async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const items = ((await h.http().get(`/export-versions/${s.versionId}`).set(bearer(owner))).body as { items: { orderId: string; orderRef: string }[] }).items;
    const ref = (orderId: string) => items.find((i) => i.orderId === orderId)!.orderRef;
    return { ...s, refs: { paid: ref(s.orders.paid), deposit: ref(s.orders.deposit), unpaid: ref(s.orders.unpaid) } };
  };
  const importCsv = (versionId: string, csv: string, token = owner, carrierCode = 'VTP') =>
    h.http().post(`/export-versions/${versionId}/carrier-results/import`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ carrierCode, filename: 'ket-qua-portal.csv', csv });
  const status = async (versionId: string) => ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { status: string }).status;
  const outcome = (v: ImportView, lineNo: number) => v.rows.find((r) => r.lineNo === lineNo)!.outcome;

  it('EXP-12 only approved, not yet submitted items are matched; every other row is listed, nothing is guessed', async () => {
    const s = await scenario();
    const w = (n: number) => `VTP${randomUUID().replace(/-/g, '').slice(0, 10)}${n}`;
    const csv = [
      'Ma don hang,Ma van don,Tien thu ho (COD)',
      `${s.refs.paid},${w(1)},0`,
      `${s.refs.unpaid},${w(2)},500000`, // rejected at approval
      `FFFFFFFFFF,${w(3)},1000`, // not in this version
      `${s.refs.paid.toLowerCase()},${w(4)},0`, // the same order again
      `,${w(5)},`, // unreadable
      `${s.refs.deposit},${w(6)},250000`, // the portal recorded another COD
    ].join('\n');
    expect((await importCsv(s.versionId, csv, staff)).status).toBe(403);
    const r = await importCsv(s.versionId, csv);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const v = r.body as ImportView;
    expect([v.rowCount, v.matchedCount, v.reviewCount]).toEqual([6, 2, 4]);
    expect([2, 3, 4, 5, 6, 7].map((n) => outcome(v, n))).toEqual(['MATCHED', 'NOT_APPROVED', 'UNKNOWN_ORDER_REF', 'DUPLICATE_IN_FILE', 'INVALID_ROW', 'MATCHED']);
    expect(v.fileSha256).toBe(createHash('sha256').update(Buffer.from(csv, 'utf8')).digest('hex'));
    expect(await status(s.versionId)).toBe('SUBMITTED'); // both approved orders now have a waybill
    const results = (await admin.query('SELECT source, status, cod_sent::text, cod_accepted::text, exception_code, shipping_account_id FROM carrier_batch_results WHERE version_id = $1 ORDER BY cod_sent', [s.versionId])).rows;
    expect(results).toEqual([
      { source: 'MANUAL_IMPORT', status: 'SUCCEEDED', cod_sent: '0', cod_accepted: '0', exception_code: null, shipping_account_id: null },
      { source: 'MANUAL_IMPORT', status: 'SUCCEEDED', cod_sent: '300000', cod_accepted: '250000', exception_code: 'CARRIER_COD_MISMATCH', shipping_account_id: null },
    ]);
    // Shipments follow (the carrier.item_succeeded consumer); the COD mismatch is an exception there.
    for (const row of v.rows.filter((x) => x.resultId)) await h.app.get(CreateShipment).execute({ tenantId: world.a.id, userId: null }, row.resultId!);
    const mismatch = (await admin.query("SELECT count(*)::int AS n FROM shipment_exceptions x JOIN shipments s ON s.id = x.shipment_id WHERE s.version_id = $1 AND x.kind = 'CARRIER_COD_MISMATCH'", [s.versionId])).rows[0].n;
    expect(mismatch).toBe(1);
    // The same file again is refused; the stored copy is the exact bytes.
    expect((await importCsv(s.versionId, csv)).body.code).toBe('FILE_ALREADY_IMPORTED');
    const stored = (await admin.query('SELECT f.sha256 FROM carrier_result_imports i JOIN stored_files f ON f.tenant_id = i.tenant_id AND f.storage_key = i.storage_key WHERE i.id = $1', [v.id])).rows[0];
    expect(stored.sha256).toBe(v.fileSha256);
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.results_imported' AND entity_id = $2", [world.a.id, v.id])).rowCount).toBe(1);
    // An imported item is done: the API path does not call the carrier for it.
    const out = await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: s.paid.id, shippingAccountId: account.id });
    expect(out).toMatchObject({ outcome: 'SUCCEEDED', alreadyDone: true });
  });

  it('a partial import leaves the version PARTIALLY_SUBMITTED; already submitted orders and reused waybills are refused; a later file completes it', async () => {
    const s = await scenario();
    const w1 = `VTPA${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const first = (await importCsv(s.versionId, `Ma don hang,Ma van don\n${s.refs.paid},${w1}`)).body as ImportView;
    expect(first.matchedCount).toBe(1);
    expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED');
    const second = (await importCsv(s.versionId, `Ma don hang,Ma van don\n${s.refs.paid},VTPB${randomUUID().slice(0, 8)}\n${s.refs.deposit},${w1}`)).body as ImportView;
    expect(second.rows.map((r) => r.outcome)).toEqual(['ALREADY_SUBMITTED', 'WAYBILL_IN_USE']);
    expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED'); // nothing matched: nothing changes
    const third = (await importCsv(s.versionId, `Ma don hang,Ma van don\n${s.refs.deposit},VTPC${randomUUID().replace(/-/g, '').slice(0, 10)}`)).body as ImportView;
    expect(third.matchedCount).toBe(1);
    expect(await status(s.versionId)).toBe('SUBMITTED');
    const list = (await h.http().get(`/export-versions/${s.versionId}/carrier-results/imports`).set(bearer(staff))).body.items as ImportView[];
    expect(list.map((x) => x.matchedCount)).toEqual([1, 0, 1]);
    expect((await importCsv(s.versionId, 'Ma don hang,Ghi chu\nA,B')).body).toMatchObject({ code: 'MISSING_COLUMNS', meta: { missing: ['Ma van don'] } });
    expect((await h.http().get(`/export-versions/${randomUUID()}/carrier-results/imports`).set(bearer(owner))).status).toBe(404);
  });

  it('HOLD-14 (12c) a file with a line for an order whose hold is OPEN is refused as a whole (ORDER_HOLD_OPEN); nothing is recorded', async () => {
    const s = await scenario();
    const reported = await h.http().post(`/orders/${s.orders.paid}/hold-reports`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'VTP', waybill: 'VTP-LATE', reason: 'khách báo có hai vận đơn' });
    expect(reported.status, JSON.stringify(reported.body)).toBe(201);
    const csv = `Ma don hang,Ma van don\n${s.refs.paid},VTPH${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const refused = await importCsv(s.versionId, csv);
    expect([refused.status, refused.body.code]).toEqual([409, 'ORDER_HOLD_OPEN']);
    expect((await admin.query('SELECT 1 FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rowCount).toBe(0);
    expect(await status(s.versionId)).toBe('PARTIALLY_APPROVED');
  });

  it('B-8 (11.E) a file with a line for an order with an open request is refused as a whole (CHANGE_REQUEST_OPEN); nothing is recorded', async () => {
    const s = await scenario();
    await insertRequestWithoutParcel(admin, { exportItemId: s.paid.exportItemId, requestedBy: world.a.staff.id });
    const refused = await importCsv(s.versionId, `Ma don hang,Ma van don\n${s.refs.paid},VTPC${randomUUID().replace(/-/g, '').slice(0, 10)}`);
    expect([refused.status, refused.body.code, refused.body.meta]).toEqual([409, 'CHANGE_REQUEST_OPEN', { orderId: s.orders.paid }]);
    expect((await admin.query('SELECT 1 FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rowCount).toBe(0);
    expect(await status(s.versionId)).toBe('PARTIALLY_APPROVED');
  });

  /** Two approved orders, and a file that names the one with the higher id first. */
  const twoOrders = async () => {
    const s = await scenario();
    const [low, high] = [
      { id: s.orders.paid, ref: s.refs.paid },
      { id: s.orders.deposit, ref: s.refs.deposit },
    ].sort((a, b) => (a.id < b.id ? -1 : 1)) as [{ id: string; ref: string }, { id: string; ref: string }];
    const waybill = () => `VTPL${randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const csv = `Ma don hang,Ma van don\n${high.ref},${waybill()}\n${low.ref},${waybill()}`;
    return { live: s.live, low: low.id, high: high.id, send: () => importCsv(s.versionId, csv).then((r) => r) };
  };

  it('EXP-19 the rows go in by ascending order id, not in the order of the file: while the lower order is awaited, the higher one is free', async () => {
    const { holding, waitsFor, isFree } = lockProbe(admin);
    const { low, high, send } = await twoOrders();
    let importing!: ReturnType<typeof send>;
    await holding('SELECT 1 FROM orders WHERE id', low, async (holder) => {
      importing = send();
      await waitsFor(holder);
      expect(await isFree('orders', high)).toBe(true);
    });
    const r = await importing;
    expect([r.status, (r.body as ImportView).rows.map((x) => [x.lineNo, x.outcome])]).toEqual([201, [[2, 'MATCHED'], [3, 'MATCHED']]]);
  });

  it('EXP-19 an import and a consolidation that locks the same orders: both finish', async () => {
    const { holding, waitsFor } = lockProbe(admin);
    const { live, low, send } = await twoOrders();
    let consolidating!: Promise<string>;
    let importing!: ReturnType<typeof send>;
    await holding('SELECT 1 FROM orders WHERE id', low, async (holder) => {
      consolidating = h.app
        .get(ConsolidateLivestream)
        .execute({ tenantId: world.a.id, userId: null }, live, 'MANUAL')
        .then(() => 'done', (e: { code?: string; message: string }) => `${e.code} ${e.message}`);
      const first = await waitsFor(holder); // it comes before the import in the queue for the lower order
      importing = send();
      await waitsFor(first);
    });
    expect([await consolidating, (await importing).status]).toEqual(['done', 201]);
  });

  describe('EXP-21 a file about an approved version, while a later batch with the same orders is decided; neither waits for the other', () => {
    /** The two orders, and a second batch of their livestream that waits for its decision. */
    const twoBatches = async () => {
      const s = await twoOrders();
      const actor = { tenantId: world.a.id, userId: null };
      const run = await h.app.get(ConsolidateLivestream).execute(actor, s.live, 'MANUAL');
      const later = (await h.app.get(CreateBatchForRun).execute(actor, { runId: run.id, livestreamId: s.live })).batch.currentVersionId!;
      await h.app.get(GenerateExportFiles).execute(actor, later);
      await h.app.get(OpenApprovalRequest).execute(actor, later);
      const decide = async () => {
        const r = await approveAll(h, owner, later);
        return { status: r.status, body: r.body as { code: string; meta: { reason: string; orderId: string }; items: { id: string; orderId: string; outcome: string }[] } };
      };
      return { ...s, decide };
    };

    it('the file is stored after the decision has compared its version: the decision looks at its orders again and refuses (STALE_VERSION)', async () => {
      const { low, high, send, decide } = await twoBatches();
      const held = holdNext(h.app.get(OrderRepository), 'lockForDecision');
      const deciding = decide();
      try {
        await held.pid;
        expect((await send()).status).toBe(201);
      } finally {
        held.release();
      }
      const { status, body } = await deciding;
      expect([status, body.code, body.meta.reason]).toEqual([409, 'STALE_VERSION', 'ORDER_CHANGED']);
      expect([low, high]).toContain(body.meta.orderId);
    });

    it('the decision ends while the rows of the file are being stored: it stands, and the orders are not sent a second time', async () => {
      const { low, high, send, decide } = await twoBatches();
      const held = holdNext(h.app.get(CarrierResultRepository), 'insertImported');
      const importing = send();
      let decided!: Awaited<ReturnType<typeof decide>>;
      try {
        await held.pid;
        decided = await decide();
      } finally {
        held.release();
      }
      expect([decided.status, (await importing).status]).toEqual([201, 201]);
      for (const orderId of [low, high]) {
        const item = decided.body.items.find((i) => i.orderId === orderId)!;
        expect(item.outcome).toBe('APPROVED');
        expect(await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: item.id, shippingAccountId: account.id })).toEqual({ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' });
      }
    });
  });

  it('a version that is not approved, or whose approval was invalidated, accepts no portal results', async () => {
    const s = await scenario();
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    const { MarkStaleVersions } = await import('../src/modules/exports/application/versions');
    await h.app.get(MarkStaleVersions).execute({ tenantId: world.a.id, userId: null }, { orderId: s.orders.deposit }, 'payment verified');
    const r = await importCsv(s.versionId, `Ma don hang,Ma van don\n${s.refs.paid},VTPD${randomUUID().slice(0, 8)}`);
    expect([r.status, r.body.code]).toEqual([409, 'VERSION_NOT_CURRENT']);
    expect((await admin.query('SELECT count(*)::int AS n FROM carrier_batch_results WHERE version_id = $1', [s.versionId])).rows[0].n).toBe(0);
  });
});
