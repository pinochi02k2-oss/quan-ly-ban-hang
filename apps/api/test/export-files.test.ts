import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SIMULATED_BANNER } from '../src/modules/exports/application/excel-writer';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun, MarkStaleVersions } from '../src/modules/exports/application/versions';
import { carrierRows, carrierSheet, SHEETS, shopSummarySheets, type CarrierTemplate, type ExportContext, type ExportItem } from '../src/modules/exports/domain/workbooks';
import { WriteExcelFileWriter } from '../src/modules/exports/infrastructure/write-excel-file.writer';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/** Files are read back with exceljs (test-only), an independent reader: we assert on bytes, not intent. */
const writer = new WriteExcelFileWriter();
const load = async (bytes: Buffer) => {
  const wb = new ExcelJS.Workbook();
  // exceljs' typings predate Node's generic Buffer; the bytes are a plain Node Buffer.
  await wb.xlsx.load(bytes as unknown as ArrayBuffer);
  return wb;
};
type Value = string | number | null;
const cells = (ws: ExcelJS.Worksheet, row: number, width: number): Value[] =>
  Array.from({ length: width }, (_, c) => {
    const v = ws.getRow(row).getCell(c + 1).value;
    return v === undefined || v === null ? null : (v as string | number);
  });
const rowsFrom = (ws: ExcelJS.Worksheet, first: number, width: number): Value[][] => {
  const out: Value[][] = [];
  for (let r = first; r <= ws.rowCount; r++) out.push(cells(ws, r, width));
  return out;
};

/** The GENERIC_CARRIER v1 seed of migration 0023, as the repository returns it (asserted against the database below). */
const GENERIC: CarrierTemplate = {
  templateId: 'GENERIC_CARRIER',
  version: 1,
  carrierCode: 'GENERIC',
  readiness: 'NOT_VERIFIED',
  sheetName: 'Don hang',
  codMax: '100000000',
  columns: [
    { header: 'Ma don hang', field: 'orderRef', required: true, maxLength: 50 },
    { header: 'Ten nguoi nhan', field: 'customerName', required: true, maxLength: 100 },
    { header: 'So dien thoai', field: 'phone', required: true, maxLength: 15 },
    { header: 'Dia chi', field: 'addressLine', required: true, maxLength: 200 },
    { header: 'Phuong/Xa', field: 'wardName', required: true, maxLength: 100 },
    { header: 'Tinh/Thanh pho', field: 'provinceName', required: true, maxLength: 100 },
    { header: 'Ten hang hoa', field: 'productsText', required: true, maxLength: 500 },
    { header: 'So luong', field: 'totalQuantity', required: true },
    { header: 'Tien thu ho (COD)', field: 'finalCod', required: true },
    { header: 'Gia tri hang hoa', field: 'merchandiseTotal', required: true },
    { header: 'Ghi chu', field: 'deliveryNotes', required: false, maxLength: 500 },
  ],
};

const item = (n: number, over: Partial<Omit<ExportItem, 'row'>> & { row?: Partial<ExportItem['row']> }): ExportItem => ({
  orderId: randomUUID(),
  position: n,
  orderRef: `LS-000${n}`,
  merchandiseTotal: '500000',
  verifiedDeposits: '0',
  netVerifiedPaid: '0',
  outstandingMerchandise: '500000',
  finalCod: '500000',
  paymentStatus: 'UNPAID',
  blocksSubmission: false,
  calcVersion: 'FIN-1',
  reasonCodes: [],
  addressResult: 'VALID',
  exceptionCodes: [],
  ...over,
  row: {
    orderRef: `LS-000${n}`,
    customerName: 'Nguyễn Văn A',
    phone: '0912345678',
    provinceCode: '01',
    provinceName: 'Thành phố Hà Nội',
    districtCode: '',
    wardCode: '00004',
    wardName: 'Phường Ba Đình',
    addressLine: '5 Hàng Bài',
    products: ['Áo thun'],
    variants: ['AO-01'],
    quantities: [1],
    deliveryNotes: '',
    shippingPreference: '',
    ...over.row,
  },
});

const ITEMS: ExportItem[] = [
  item(1, { paymentStatus: 'FULLY_PAID', finalCod: '0', netVerifiedPaid: '500000', outstandingMerchandise: '0', row: { quantities: [2], deliveryNotes: '=gọi trước' } }),
  item(2, {
    paymentStatus: 'DEPOSIT_PAID',
    finalCod: '300000',
    verifiedDeposits: '200000',
    netVerifiedPaid: '200000',
    outstandingMerchandise: '300000',
    row: { customerName: 'Trần Thị B', phone: '0987654321', provinceCode: '79', provinceName: 'Thành phố Hồ Chí Minh', wardCode: '25747', wardName: 'Phường Thủ Dầu Một', addressLine: '12 Lê Lợi', products: ['Áo thun', 'Quần'], variants: ['AO-01', ''], quantities: [1, 1] },
  }),
  item(3, { addressResult: 'INVALID', exceptionCodes: ['ADDRESS_INVALID'], row: { customerName: '', phone: '', provinceCode: '', provinceName: '', wardCode: '', wardName: '', addressLine: '' } }),
  item(4, { merchandiseTotal: '150000000', outstandingMerchandise: '150000000', finalCod: '150000000' }),
];

const CTX: ExportContext = {
  shopName: 'Shop Demo',
  livestreamTitle: 'Live tối thứ 6',
  livestreamStartedAt: new Date('2026-11-27T12:00:00Z'),
  batchId: '00000000-0000-4000-8000-000000000001',
  versionNo: 1,
  versionStatus: 'GENERATED',
  generatedAt: new Date('2026-11-27T14:30:00Z'),
  calcVersion: 'FIN-1',
  contentHash: 'abcdef0123456789'.repeat(4),
  isSimulated: false,
};

describe('File A / File B layouts (EXCEL §3–§4, pure, read back with exceljs)', () => {
  it('EXP-04 golden file: GENERIC_CARRIER v1 File B matches the expected workbook cell by cell; EXP-10 invalid rows are excluded with reasons', async () => {
    const golden = JSON.parse(readFileSync(path.join(__dirname, 'golden', 'carrier-GENERIC_CARRIER-v1.json'), 'utf8')) as { sheetName: string; rows: Value[][]; excluded: unknown[] };
    const r = carrierRows(GENERIC, ITEMS);
    expect(r.excluded).toEqual(golden.excluded);
    expect(r.included.map((i) => i.orderRef)).toEqual(['LS-0001', 'LS-0002']);
    const wb = await load(await writer.write({ sheets: [carrierSheet(GENERIC, r.rows)] }));
    const ws = wb.getWorksheet(golden.sheetName)!;
    expect(rowsFrom(ws, 1, GENERIC.columns.length)).toEqual(golden.rows);
    expect(ws.getRow(2).getCell(3).type).toBe(ExcelJS.ValueType.String); // the phone keeps its leading zero as text
    expect(ws.getRow(2).getCell(9).numFmt).toBe('#,##0');
  });

  it('EXP-01 X-1: All Orders holds every order exactly once; the views filter it; Statistics reconciles and lists the excluded', async () => {
    const r = carrierRows(GENERIC, ITEMS);
    const wb = await load(await writer.write({ sheets: shopSummarySheets(CTX, ITEMS, [{ carrierCode: 'GENERIC', included: r.included.length }], r.excluded) }));
    expect(wb.worksheets.map((w) => w.name)).toEqual(Object.values(SHEETS));
    const data = (name: string) => rowsFrom(wb.getWorksheet(name)!, 10, 22); // 7 header lines, a spacer, the header row
    const all = data(SHEETS.all);
    expect(all.map((row) => row[1])).toEqual(['LS-0001', 'LS-0002', 'LS-0003', 'LS-0004']);
    expect(all.map((row) => row[0])).toEqual([1, 2, 3, 4]);
    expect(wb.getWorksheet(SHEETS.all)!.getRow(9).getCell(16).value).toBe('COD');
    expect(all.map((row) => row[15])).toEqual([0, 300000, 500000, 150000000]); // EXP-02 fully paid COD 0, EXP-03 deposit COD = remaining
    expect(all[0]![16]).toBe('Đã thanh toán đủ (FULLY_PAID)');
    expect(all[1]![8]).toBe('Áo thun\nQuần');
    expect(data(SHEETS.fullyPaid).map((row) => row[1])).toEqual(['LS-0001']);
    expect(data(SHEETS.deposit).map((row) => row[1])).toEqual(['LS-0002']);
    expect(data(SHEETS.unpaid).map((row) => row[1])).toEqual(['LS-0003', 'LS-0004']);
    expect(data(SHEETS.address).map((row) => row[1])).toEqual(['LS-0003']);
    expect(data(SHEETS.paymentReview)).toEqual([]);
    const stats = rowsFrom(wb.getWorksheet(SHEETS.statistics)!, 10, 4);
    const stat = (label: string) => stats.find((row) => row[0] === label)?.[1];
    expect(stat('Tổng số đơn')).toBe(4);
    expect(stat('Σ COD')).toBe(all.reduce((a, row) => a + (row[15] as number), 0));
    expect(stat('Σ Tổng tiền hàng')).toBe(151500000);
    expect(stat('Đơn trong file vận chuyển GENERIC')).toBe(2);
    expect(stat('Đơn bị loại khỏi file vận chuyển')).toBe(2);
    const start = stats.findIndex((row) => row[0] === 'DANH SÁCH BỊ LOẠI (EXCLUDED)');
    expect(stats.slice(start + 1).map((row) => [row[1], row[3]])).toEqual([
      ['LS-0003', 'ADDRESS_INVALID\nMISSING_customerName\nMISSING_phone\nMISSING_addressLine\nMISSING_wardName\nMISSING_provinceName'],
      ['LS-0004', 'COD_ABOVE_CARRIER_MAX'],
    ]);
    const header = rowsFrom(wb.getWorksheet(SHEETS.all)!, 1, 1).slice(0, 7).map((row) => row[0]);
    expect(header).toContain('Shop: Shop Demo');
    expect(header).toContain('Phiên bản tính tiền: FIN-1 — Mã băm nội dung: abcdef012345');
    expect(header.find((l) => String(l).startsWith('Tạo lúc:'))).toMatch(/21:30:00.*Asia\/Ho_Chi_Minh/);
  });

  it('EXP-11 a simulated version carries the banner on every sheet of both files', async () => {
    const a = await load(await writer.write({ sheets: shopSummarySheets({ ...CTX, isSimulated: true }, ITEMS, [], []), simulatedBanner: true }));
    for (const ws of a.worksheets) expect(ws.getRow(1).getCell(1).value).toBe(SIMULATED_BANNER);
    const b = await load(await writer.write({ sheets: [carrierSheet(GENERIC, carrierRows(GENERIC, ITEMS).rows)], simulatedBanner: true }));
    expect(b.worksheets[0]!.getRow(1).getCell(1).value).toBe(SIMULATED_BANNER);
  });
});

describe('export files of a version: generation, storage, checksum, audited download (7.5)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let accountId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'xf');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    accountId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const orderOf = async (live: string, author: string) =>
    (
      await admin.query<{ id: string; customer_id: string }>(
        'SELECT DISTINCT o.id, o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE o.livestream_id = $1 AND lc.author_platform_id = $2',
        [live, author],
      )
    ).rows[0]!;
  const pay = async (orderId: string, amount: string, purpose: string) => {
    const r = await h.http().post(`/orders/${orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount, method: 'BANK_TRANSFER', purpose, occurredAt: new Date().toISOString() });
    await h.http().post(`/payments/${(r.body as { transaction: { id: string } }).transaction.id}/verify`).set(bearer(owner)).send({ evidenceRef: 'sk#1' });
  };
  const download = (fileId: string) =>
    h
      .http()
      .get(`/export-files/${fileId}/download`)
      .set(bearer(owner))
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  /** Three customers: fully paid and deposit (with addresses), unpaid (no address). Consolidated; v1 generated. */
  const scenario = async () => {
    const sfx = randomUUID().slice(0, 6);
    const p = (await h.http().post('/products').set(bearer(owner)).send({ name: `Áo ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] })).body as { id: string };
    const live = ((await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId: accountId, title: `Live ${sfx}` })).body as { id: string }).id;
    await h.http().post(`/livestreams/${live}/items`).set(bearer(owner)).send({ liveCode: 'A12', productId: p.id });
    await h.http().post(`/livestreams/${live}/start`).set(bearer(owner));
    await h
      .http()
      .post(`/livestreams/${live}/comments/import`)
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ comments: ['paid', 'deposit', 'unpaid'].map((a, i) => ({ platformCommentId: `${a}-${live}`, authorPlatformId: `${a}-${sfx}`, authorName: a, text: 'A12', platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) });
    const paid = await orderOf(live, `paid-${sfx}`);
    const deposit = await orderOf(live, `deposit-${sfx}`);
    const unpaid = await orderOf(live, `unpaid-${sfx}`);
    for (const o of [paid, deposit]) {
      const addr = (await h.http().post(`/customers/${o.customer_id}/addresses`).set(bearer(owner)).send({ recipientName: 'Người nhận', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' })).body as { id: string };
      const v = ((await h.http().get(`/orders/${o.id}`).set(bearer(owner))).body as { version: number }).version;
      await h.http().patch(`/orders/${o.id}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ addressId: addr.id });
    }
    await pay(paid.id, '500000', 'FULL');
    await pay(deposit.id, '200000', 'DEPOSIT');
    await h.http().post(`/livestreams/${live}/end`).set(bearer(owner));
    const run = await h.app.get(ConsolidateLivestream).execute(actor(), live, 'LIVESTREAM_ENDED');
    const { batch } = await h.app.get(CreateBatchForRun).execute(actor(), { runId: run.id, livestreamId: live });
    return { live, batch, versionId: batch.currentVersionId!, paid: paid.id, deposit: deposit.id, unpaid: unpaid.id };
  };

  it('the published GENERIC_CARRIER v1 template is the one the golden file was made from', async () => {
    const r = (await admin.query("SELECT carrier_code, readiness, definition FROM carrier_templates WHERE template_id = 'GENERIC_CARRIER' AND version = 1")).rows[0];
    expect(r).toMatchObject({ carrier_code: GENERIC.carrierCode, readiness: 'NOT_VERIFIED' });
    expect(r.definition).toStrictEqual({ sheetName: GENERIC.sheetName, codMax: GENERIC.codMax, columns: GENERIC.columns });
  });

  it('EXP-07 File A and File B are generated once from the frozen items; the stored checksum equals the downloaded bytes; downloads are audited', async () => {
    const s = await scenario();
    const g = await h.app.get(GenerateExportFiles).execute(actor(), s.versionId);
    expect(g.created).toBe(true);
    expect(g.files.map((f) => [f.kind, f.carrierCode, f.rowCount, f.excludedCount])).toEqual([
      ['SHOP_SUMMARY', null, 3, 1],
      ['CARRIER_IMPORT', 'GENERIC', 2, 1],
    ]);
    for (const f of g.files) {
      expect(f.storageKey).toMatch(new RegExp(`^t/${world.a.id}/exports/${s.batch.id}/${s.versionId}/`));
      const res = await download(f.id);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('spreadsheetml');
      const bytes = res.body as Buffer;
      const sha = createHash('sha256').update(bytes).digest('hex');
      expect(sha).toBe(f.sha256);
      expect(res.headers['x-content-sha256']).toBe(f.sha256);
      expect(bytes.length).toBe(f.byteSize);
      const stored = (await admin.query('SELECT sha256, byte_size FROM stored_files WHERE tenant_id = $1 AND storage_key = $2', [world.a.id, f.storageKey])).rows[0];
      expect(stored).toEqual({ sha256: f.sha256, byte_size: f.byteSize });
    }
    const audits = await admin.query("SELECT entity_id FROM audit_logs WHERE tenant_id = $1 AND action = 'export.file_downloaded' AND entity_id = ANY($2::text[])", [world.a.id, g.files.map((f) => f.id)]);
    expect(audits.rowCount).toBe(2);
    // Idempotent: the consumer may run again; the files are not rebuilt.
    const again = await h.app.get(GenerateExportFiles).execute(actor(), s.versionId);
    expect(again.created).toBe(false);
    expect(again.files.map((f) => f.id)).toEqual(g.files.map((f) => f.id));
    expect((await h.http().get(`/export-versions/${s.versionId}/files`).set(bearer(owner))).body.items).toHaveLength(2);
    // Write-once storage.
    const grants = await admin.query("SELECT has_table_privilege('lsc_app', 'stored_files', 'UPDATE') AS u, has_table_privilege('lsc_app', 'stored_files', 'DELETE') AS d");
    expect(grants.rows[0]).toEqual({ u: false, d: false });
  });

  it('EXP-01/02/03/10 the generated File A reconciles with the version; the unpaid order without address is excluded from File B and listed', async () => {
    const s = await scenario();
    const g = await h.app.get(GenerateExportFiles).execute(actor(), s.versionId);
    const a = await load((await download(g.files[0]!.id)).body as Buffer);
    const all = rowsFrom(a.getWorksheet(SHEETS.all)!, 10, 22);
    expect(all).toHaveLength(3);
    const version = (await h.http().get(`/export-versions/${s.versionId}`).set(bearer(owner))).body as { items: { orderId: string; position: number; orderRef: string; finalCod: string }[] };
    expect(all.map((row) => row[1])).toEqual(version.items.map((i) => i.orderRef));
    expect(all.map((row) => row[15])).toEqual(version.items.map((i) => Number(i.finalCod)));
    const ref = (id: string) => version.items.find((i) => i.orderId === id)!.orderRef;
    const cod = (id: string) => all.find((row) => row[1] === ref(id))![15];
    expect(cod(s.paid)).toBe(0);
    expect(cod(s.deposit)).toBe(300000);
    expect(all.find((row) => row[1] === ref(s.paid))![3]).toBe('0912345678');
    const b = await load((await download(g.files[1]!.id)).body as Buffer);
    const bRows = rowsFrom(b.getWorksheet('Don hang')!, 2, 11);
    expect(bRows.map((row) => row[0]).sort()).toEqual([ref(s.paid), ref(s.deposit)].sort());
    const stats = rowsFrom(a.getWorksheet(SHEETS.statistics)!, 10, 4);
    const start = stats.findIndex((row) => row[0] === 'DANH SÁCH BỊ LOẠI (EXCLUDED)');
    expect(stats.slice(start + 1).map((row) => row[1])).toEqual([ref(s.unpaid)]);
    expect(String(stats[start + 1]![3])).toContain('ADDRESS_INVALID');
  });

  it('a superseded version gets no new files; its existing files are kept as the audit reference', async () => {
    const s = await scenario();
    const g = await h.app.get(GenerateExportFiles).execute(actor(), s.versionId);
    const ver = ((await h.http().get(`/orders/${s.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${s.unpaid}`).set(bearer(owner)).set('If-Match', `"${ver}"`).send({ notes: 'Gọi trước' });
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed');
    const batch = (await h.http().get(`/export-batches/${s.batch.id}`).set(bearer(owner))).body as { currentVersionId: string };
    expect(batch.currentVersionId).not.toBe(s.versionId);
    expect((await h.app.get(GenerateExportFiles).execute(actor(), s.versionId)).files.map((f) => f.id)).toEqual(g.files.map((f) => f.id));
    const fresh = await h.app.get(GenerateExportFiles).execute(actor(), batch.currentVersionId);
    expect(fresh.created).toBe(true);
    // A version superseded before its files were built is skipped, not filled in afterwards.
    const ver2 = ((await h.http().get(`/orders/${s.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${s.unpaid}`).set(bearer(owner)).set('If-Match', `"${ver2}"`).send({ notes: 'Gọi lại' });
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed');
    const v3 = ((await h.http().get(`/export-batches/${s.batch.id}`).set(bearer(owner))).body as { currentVersionId: string }).currentVersionId;
    const ver3 = ((await h.http().get(`/orders/${s.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    await h.http().patch(`/orders/${s.unpaid}`).set(bearer(owner)).set('If-Match', `"${ver3}"`).send({ notes: 'Gọi lần 3' });
    await h.app.get(MarkStaleVersions).execute(actor(), { orderId: s.unpaid }, 'order changed');
    expect(await h.app.get(GenerateExportFiles).execute(actor(), v3)).toEqual({ files: [], created: false, skipped: 'version is SUPERSEDED' });
  });
});
