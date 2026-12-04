import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { compareCod, parseRemittanceCsv, RemittanceFileError } from '../src/modules/shipping/domain/remittance';
import { deliver, shippedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('remittance statement parsing and comparison (pure)', () => {
  it('REM-01 fee or net is derived from the other; both must add up; amounts are whole đồng', () => {
    const csv = 'Mã vận đơn,Tiền thu hộ,Phí,Thực nhận\nW0001,"300.000",15000,285000\nW0002,200000,,190000\nW0003,100000,5000,\nW0004,100000,5000,90000\nW0005,1000,2000,\nW0006,abc,,';
    expect(parseRemittanceCsv(csv)).toEqual({
      rows: [
        { lineNo: 2, waybill: 'W0001', collected: '300000', fee: '15000' },
        { lineNo: 3, waybill: 'W0002', collected: '200000', fee: '10000' },
        { lineNo: 4, waybill: 'W0003', collected: '100000', fee: '5000' },
      ],
      invalid: [
        { lineNo: 5, waybill: 'W0004', reason: 'NET_DOES_NOT_ADD_UP' },
        { lineNo: 6, waybill: 'W0005', reason: 'FEE_ABOVE_COLLECTED' },
        { lineNo: 7, waybill: 'W0006', reason: 'COLLECTED_INVALID' },
      ],
    });
    expect(() => parseRemittanceCsv('Ma van don,Phi\nW1,1')).toThrow(RemittanceFileError);
  });
  it('REM-02 the COD collected is compared exactly; fees never enter the comparison', () => {
    expect(compareCod('300000', '300000')).toEqual({ outcome: 'MATCHED', difference: '0' });
    expect(compareCod('300000', '290000')).toEqual({ outcome: 'SHORT', difference: '-10000' });
    expect(compareCod('300000', '300001')).toEqual({ outcome: 'OVER', difference: '1' });
    expect(compareCod('123456789012345678', '123456789012345679')).toEqual({ outcome: 'OVER', difference: '1' }); // beyond 2^53
  });
});

interface Run {
  id: string;
  lineCount: number;
  matchedCount: number;
  differenceCount: number;
  reviewCount: number;
  totalCollected: string;
  totalFees: string;
  totalNet: string;
  fileSha256: string;
  lines: { lineNo: number; waybill: string; outcome: string; difference: string | null; expectedCod: string | null; shipmentId: string | null; fee: string | null }[];
}

describe('carrier COD remittance reconciliation (8.6: MATCHED / SHORT / OVER / MISSING)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rem');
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

  const ctx = () => ({ tenantId: world.a.id, owner, staff, socialAccountId: socialId, shippingAccountId: account.id });
  const upload = (csv: string, token = owner) => h.http().post('/cod-remittances').set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', filename: 'doi-soat-cod.csv', csv });
  const outstanding = async () => ((await h.http().get('/cod-remittances/outstanding?carrierCode=GHN').set(bearer(staff))).body.items as { shipmentId: string; codAmount: string }[]).map((x) => x.shipmentId);

  it('REM-03 each line is settled against a delivered shipment; differences open an exception; fees are apart; MISSING lists the unpaid deliveries', async () => {
    const a = await shippedScenario(h, admin, ctx());
    const b = await shippedScenario(h, admin, ctx());
    const c = await shippedScenario(h, admin, ctx());
    await deliver(h, ctx(), a.deposit);
    await deliver(h, ctx(), b.deposit);
    await deliver(h, ctx(), a.paid); // delivered, but COD 0: nothing to remit
    const before = await outstanding();
    expect(before).toEqual(expect.arrayContaining([a.deposit.id, b.deposit.id]));
    expect(before).not.toContain(a.paid.id);
    expect(before).not.toContain(c.deposit.id); // not delivered yet
    const csv = [
      'Ma van don,Tien thu ho,Phi',
      `${a.deposit.waybill},300000,15000`,
      `${b.deposit.waybill},290000,15000`, // the carrier paid 10.000đ less
      `${c.deposit.waybill},300000,0`, // not delivered
      'SIMGHN9999999999,100000,0', // not ours
      `${a.deposit.waybill},300000,15000`, // listed twice
      ',1,1', // unreadable
    ].join('\n');
    expect((await upload(csv, staff)).status).toBe(403);
    const r = await upload(csv);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const run = r.body as Run;
    expect(run.lines.map((l) => [l.lineNo, l.outcome, l.difference])).toEqual([
      [2, 'MATCHED', '0'],
      [3, 'SHORT', '-10000'],
      [4, 'NOT_DELIVERED', null],
      [5, 'UNKNOWN_WAYBILL', null],
      [6, 'DUPLICATE_IN_FILE', null],
      [7, 'INVALID_ROW', null],
    ]);
    expect([run.lineCount, run.matchedCount, run.differenceCount, run.reviewCount]).toEqual([6, 1, 1, 4]);
    expect([run.totalCollected, run.totalFees, run.totalNet]).toEqual(['1290000', '45000', '1245000']);
    expect(run.lines[0]!.fee).toBe('15000'); // kept, not netted into the comparison
    const x = (await h.http().get(`/shipments/${b.deposit.id}`).set(bearer(staff))).body.exceptions as { kind: string; detail: Record<string, unknown> }[];
    expect(x.find((e) => e.kind === 'COD_REMITTANCE_DIFFERENCE')!.detail).toMatchObject({ expectedCod: '300000', collected: '290000', difference: '-10000' });
    const after = await outstanding();
    expect(after).not.toContain(a.deposit.id);
    expect(after).not.toContain(b.deposit.id); // remitted (short) — the difference is an exception, not "missing"
    // A shipment is settled once; the same statement is imported once.
    expect((await upload(csv)).body.code).toBe('FILE_ALREADY_IMPORTED');
    const again = (await upload(`Ma van don,Tien thu ho\n${a.deposit.waybill},300000`)).body as Run;
    expect(again.lines[0]!.outcome).toBe('ALREADY_REMITTED');
    expect((await h.http().get(`/cod-remittances/${run.id}`).set(bearer(staff))).body.lines).toHaveLength(6);
    expect((await h.http().get('/cod-remittances').set(bearer(staff))).body.items.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining([run.id, again.id]));
    expect((await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.cod_remittance_imported' AND entity_id = $2", [world.a.id, run.id])).rowCount).toBe(1);
    const stored = (await admin.query('SELECT f.sha256 FROM cod_remittance_runs r JOIN stored_files f ON f.tenant_id = r.tenant_id AND f.storage_key = r.storage_key WHERE r.id = $1', [run.id])).rows[0];
    expect(stored.sha256).toBe(run.fileSha256);
    // The order ledger is not touched by a remittance.
    const ledger = (await admin.query('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = $1', [a.s.orders.deposit])).rows[0].n;
    expect(ledger).toBe(1);
  });

  it('REM-04 the database keeps a shipment from being settled twice and checks every difference', async () => {
    const t = await shippedScenario(h, admin, ctx());
    await deliver(h, ctx(), t.deposit);
    const run = (await upload(`Ma van don,Tien thu ho\n${t.deposit.waybill},300005`)).body as Run;
    expect(run.lines[0]).toMatchObject({ outcome: 'OVER', difference: '5' });
    await expect(
      admin.query(
        "INSERT INTO cod_remittance_lines (tenant_id, run_id, line_no, waybill, shipment_id, expected_cod, collected, fee, difference, outcome) VALUES ($1, $2, 99, $3, $4, 300000, 300000, 0, 0, 'MATCHED')",
        [world.a.id, run.id, t.deposit.waybill, t.deposit.id],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      admin.query("INSERT INTO cod_remittance_lines (tenant_id, run_id, line_no, waybill, shipment_id, expected_cod, collected, fee, difference, outcome) VALUES ($1, $2, 98, 'X', NULL, 1, 2, 0, 5, 'INVALID_ROW')", [world.a.id, run.id]),
    ).rejects.toMatchObject({ code: '23514' }); // the difference must be collected − expected
  });
});
