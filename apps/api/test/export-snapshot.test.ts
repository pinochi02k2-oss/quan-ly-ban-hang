import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SnapshotBuilder } from '../src/modules/exports/application/snapshot-builder';
import { contentHash, type FrozenItem } from '../src/modules/exports/domain/snapshot';
import { PiiCipher } from '../src/shared/application/pii';
import { TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { pgClient } from '../src/shared/infrastructure/db/db';
import { adminPool, createHarness, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

interface Line {
  /** Last digits of the item id: items added at the same moment are listed by id. */
  id: number;
  sku: string;
  name: string;
  quantity: number;
  price: string;
  discount?: string;
  status?: 'ACTIVE' | 'WAITLISTED' | 'REMOVED';
}
interface Payment {
  amount: string;
  type?: 'PAYMENT' | 'REFUND';
  purpose?: 'DEPOSIT' | 'FULL' | 'OTHER';
  status?: 'PENDING' | 'VERIFIED';
}
interface Spec {
  /** First digits of the order id, so also of its reference; every value in the snapshot is fixed. */
  id: number;
  /** Minutes after the first order. */
  at: number;
  status?: 'DRAFT' | 'CONFIRMED' | 'CANCELLED';
  version?: number;
  shipTo?: { recipientName: string; phone: string; provinceCode: string; districtCode: string | null; wardCode: string; line: string };
  /** An address without the id of the customer's address it was copied from. */
  withoutAddressId?: boolean;
  shippingFee?: string;
  orderDiscount?: string;
  notes?: string;
  items?: Line[];
  payments?: Payment[];
}

const HANOI = { recipientName: 'Nguyễn Thị Mẫu', phone: '0912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const shirt = (id: number, more: Partial<Line> = {}): Line => ({ id, sku: 'AO-DO-M', name: 'Áo thun đỏ', quantity: 1, price: '150000', ...more });
const orderId = (n: number) => `${String(n).padStart(8, '0')}-e130-4000-8000-000000000000`;

/**
 * Orders of the kinds the frozen content depends on. Two were created at the same moment (5 and 6): the smaller id comes
 * first. An order that a carrier already has needs an approved version; real submissions test it (ONE-01, ONE-04, SHP-01, LWK-04).
 */
const MIXED: Spec[] = [
  {
    id: 1,
    at: 0,
    version: 3,
    shipTo: HANOI,
    shippingFee: '30000',
    orderDiscount: '10000',
    notes: 'Gọi trước khi giao',
    items: [shirt(12, { quantity: 2, discount: '5000' }), { id: 11, sku: 'QU-DEN-L', name: 'Quần đen "L"', quantity: 1, price: '250000' }],
    payments: [{ amount: '100000', purpose: 'DEPOSIT' }],
  },
  { id: 2, at: 1, status: 'CONFIRMED', shipTo: { ...HANOI, recipientName: 'Trần Văn Thử', line: '12 Lý Thường Kiệt' }, items: [shirt(21)], payments: [{ amount: '150000', purpose: 'FULL' }] },
  { id: 3, at: 2, items: [shirt(31)] },
  { id: 4, at: 3, shipTo: { ...HANOI, provinceCode: '99' }, items: [shirt(41)] },
  { id: 6, at: 4, shipTo: { ...HANOI, wardCode: '99999' }, items: [shirt(61)] },
  { id: 5, at: 4, shipTo: { ...HANOI, wardCode: '25747' }, items: [shirt(51)] },
  { id: 7, at: 6, shipTo: { ...HANOI, districtCode: '001', line: '12' }, items: [shirt(71)] },
  { id: 8, at: 7, shipTo: HANOI, items: [shirt(81), shirt(82, { sku: 'AO-XANH-S', name: 'Áo thun xanh', status: 'WAITLISTED' })] },
  { id: 9, at: 8, shipTo: HANOI, items: [shirt(91, { status: 'REMOVED' }), shirt(92, { quantity: 3 })], payments: [{ amount: '450000', purpose: 'OTHER', status: 'PENDING' }] },
  { id: 10, at: 9, shipTo: HANOI },
  { id: 11, at: 10, status: 'CANCELLED', shipTo: HANOI, items: [shirt(111)] },
  { id: 12, at: 11, shipTo: HANOI, items: [shirt(121)], payments: [{ amount: '150000', purpose: 'FULL' }, { amount: '50000', type: 'REFUND' }] },
  { id: 13, at: 12, shipTo: HANOI, withoutAddressId: true, items: [shirt(131)] },
];

describe('the frozen items of a livestream, rebuilt from live data (EXP-13, EXP-14)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let addressId: string;
  let customerId: string;
  let variantId: string;
  let socialId: string;

  const inTenant = <T>(fn: (tx: Tx) => Promise<T>) => h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id }, fn);

  const store = async (db: pg.PoolClient, title: string, specs: Spec[]): Promise<string> => {
    const t = world.a.id;
    const live = (await db.query<{ id: string }>('INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, $3) RETURNING id', [t, socialId, title])).rows[0]!.id;
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 12, minutes));
    for (const s of specs) {
      const enc = s.shipTo ? await inTenant(() => Promise.resolve(h.app.get(PiiCipher).seal(t, 'order.ship_address', JSON.stringify(s.shipTo)))) : null;
      await db.query(
        `INSERT INTO orders (tenant_id, id, customer_id, livestream_id, source, status, version, ship_address_id, ship_address_enc, ship_province_code, ship_ward_code,
                             shipping_fee, order_discount, notes, cancel_reason, cancelled_at, created_at)
         VALUES ($1, $2, $3, $4, 'MANUAL', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
        [
          t,
          orderId(s.id),
          customerId,
          live,
          s.status ?? 'DRAFT',
          s.version ?? 1,
          s.shipTo && !s.withoutAddressId ? addressId : null,
          enc,
          s.shipTo?.provinceCode ?? null,
          s.shipTo?.wardCode ?? null,
          s.shippingFee ?? '0',
          s.orderDiscount ?? '0',
          s.notes ?? null,
          s.status === 'CANCELLED' ? 'Khách huỷ' : null,
          s.status === 'CANCELLED' ? at(s.at) : null,
          at(s.at),
        ],
      );
    }
    // The lines and payments of all orders are written in turn, so that their rows are not stored order by order.
    const rounds = Math.max(...specs.map((s) => Math.max(s.items?.length ?? 0, s.payments?.length ?? 0)));
    for (let n = 0; n < rounds; n++) {
      for (const s of specs) {
        const i = s.items?.[n];
        if (i) {
          await db.query(
            `INSERT INTO order_items (tenant_id, id, order_id, variant_id, sku, product_name, quantity, unit_price, line_discount, status, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [t, `${String(i.id).padStart(8, '0')}-e131-4000-8000-000000000000`, orderId(s.id), variantId, i.sku, i.name, i.quantity, i.price, i.discount ?? '0', i.status ?? 'ACTIVE', at(s.at)],
          );
        }
        const p = s.payments?.[n];
        if (p) {
          const verified = (p.status ?? 'VERIFIED') === 'VERIFIED';
          const type = p.type ?? 'PAYMENT';
          const original =
            type === 'REFUND' ? (await db.query<{ id: string }>("SELECT id FROM payment_transactions WHERE order_id = $1 AND type = 'PAYMENT'", [orderId(s.id)])).rows[0]!.id : null;
          await db.query(
            `INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, status, reconciliation_status, occurred_at, original_transaction_id,
                                               evidence_ref, recorded_by, verified_by, verified_at)
             VALUES ($1, $2, $3, $4, 'BANK_TRANSFER', $5, $6, $7, $8, $9, $10, 'sk#1', $11, $12, $13)`,
            [
              t,
              orderId(s.id),
              customerId,
              p.amount,
              type,
              p.purpose ?? 'OTHER',
              verified ? 'VERIFIED' : 'PENDING',
              verified ? 'MANUALLY_CONFIRMED' : 'UNRECONCILED',
              at(60 + n),
              original,
              world.a.staff.id,
              verified ? world.a.owner.id : null,
              verified ? at(70) : null,
            ],
          );
        }
      }
    }
    return live;
  };

  /** One transaction: a line then needs no higher version of its order (0063), so every order keeps the version of its spec. */
  const livestream = async (title: string, specs: Spec[]): Promise<string> => {
    const db = await admin.connect();
    try {
      await db.query('BEGIN');
      const live = await store(db, title, specs);
      await db.query('COMMIT');
      return live;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    } finally {
      db.release();
    }
  };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'snap');
    h = await createHarness();
    const t = world.a.id;
    const one = async (sql: string, params: unknown[]) => (await admin.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]!.id;
    customerId = await one("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'Khách mẫu')", [t]);
    addressId = await one(
      `INSERT INTO customer_addresses (tenant_id, customer_id, recipient_name, phone_enc, phone_hmac, province_code, ward_code, line_enc)
       VALUES ($1, $2, 'Khách mẫu', 'v1.x.y.z', repeat('0', 64), '01', '00004', 'v1.x.y.z')`,
      [t, customerId],
    );
    const productId = await one("INSERT INTO products (tenant_id, name) VALUES ($1, 'Áo thun')", [t]);
    variantId = await one("INSERT INTO product_variants (tenant_id, product_id, sku, price) VALUES ($1, $2, 'AO', 150000)", [t, productId]);
    socialId = await one("INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'Bán tay', false)", [t, `m-${t}`]);
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('EXP-13 the frozen content of thirteen different orders, and its content hash, stay what they were', async () => {
    const live = await livestream('Đủ loại đơn', MIXED);
    const items = await inTenant((tx) => h.app.get(SnapshotBuilder).build(tx, { tenantId: world.a.id }, live, null));
    const brief = (i: FrozenItem) => [Number(i.orderId.slice(0, 8)), i.addressResult, i.money.paymentStatus, i.money.finalCod, i.row.variants.join('+'), i.exceptionCodes.join('+')];
    expect(items.map(brief)).toEqual([
      [1, 'VALID', 'DEPOSIT_PAID', '435000', 'QU-DEN-L+AO-DO-M', ''],
      [2, 'VALID', 'FULLY_PAID', '0', 'AO-DO-M', ''],
      [3, 'INVALID', 'UNPAID', '150000', 'AO-DO-M', 'ADDRESS_INVALID'], // no address
      [4, 'INVALID', 'UNPAID', '150000', 'AO-DO-M', 'ADDRESS_INVALID'], // unknown province
      [5, 'INVALID', 'UNPAID', '150000', 'AO-DO-M', 'ADDRESS_INVALID'], // a ward of another province
      [6, 'INVALID', 'UNPAID', '150000', 'AO-DO-M', 'ADDRESS_INVALID'], // unknown ward
      [7, 'NEEDS_REVIEW', 'UNPAID', '150000', 'AO-DO-M', 'ADDRESS_NEEDS_REVIEW'], // a district code and a short line
      [8, 'VALID', 'UNPAID', '150000', 'AO-DO-M', 'STOCK_CONFLICT'], // one line is waitlisted
      [9, 'VALID', 'PAYMENT_REVIEW_REQUIRED', '450000', 'AO-DO-M', 'PAYMENT_REVIEW_REQUIRED'], // a pending payment; one line was removed
      [10, 'VALID', 'FULLY_PAID', '0', '', 'NO_ITEMS+ZERO_VALUE_ORDER'], // no line
      [12, 'VALID', 'PARTIALLY_REFUNDED', '50000', 'AO-DO-M', ''], // 11 is cancelled
      [13, 'INVALID', 'UNPAID', '150000', 'AO-DO-M', 'ADDRESS_INVALID'], // an address without its id counts as none
    ]);
    expect(items[0]).toEqual({
      orderId: '00000001-e130-4000-8000-000000000000',
      orderVersion: 3,
      row: {
        orderRef: '00000001E1',
        customerName: 'Nguyễn Thị Mẫu',
        phone: '0912345678',
        provinceCode: '01',
        provinceName: 'Thành phố Hà Nội',
        districtCode: '',
        wardCode: '00004',
        wardName: 'Phường Ba Đình',
        addressLine: '5 Hàng Bài',
        products: ['Quần đen "L"', 'Áo thun đỏ'],
        variants: ['QU-DEN-L', 'AO-DO-M'],
        quantities: [1, 2],
        deliveryNotes: 'Gọi trước khi giao',
        shippingPreference: '',
      },
      money: {
        merchandiseTotal: '535000',
        verifiedDeposits: '100000',
        netVerifiedPaid: '100000',
        outstandingMerchandise: '435000',
        finalCod: '435000',
        paymentStatus: 'DEPOSIT_PAID',
        blocksSubmission: false,
        calcVersion: 'FIN-1',
        reasonCodes: ['COD_REMAINING_BALANCE'],
      },
      addressResult: 'VALID',
      exceptionCodes: [],
    });
    // A new version is read from locked orders: the same content in the same order, or its own hash would never match again.
    expect(await inTenant((tx) => h.app.get(SnapshotBuilder).buildLocked(tx, { tenantId: world.a.id }, live))).toEqual(items);
    // One order alone gives exactly what it gives among the others.
    const alone = await inTenant(async (tx) => {
      const out: (FrozenItem | undefined)[] = [];
      for (const i of items) out.push(await h.app.get(SnapshotBuilder).buildOrder(tx, { tenantId: world.a.id }, i.orderId, null));
      return out;
    });
    expect(alone).toEqual(items);
    // A stored version is compared with this hash. A change of the frozen content, even a harmless one, makes every
    // current version STALE and drops its approval, so it must be a decision and never a side effect. New administrative
    // units, another default shipping or payment policy and a new calculator version change it too, here and for real versions.
    // The first hash leaves out order 10, which has no line. 11.D step 4 has changed only that one, by NO_ITEMS (ADR-016 §3.1).
    expect(contentHash(items.filter((i) => i.row.products.length > 0))).toBe('2bc160014279edf9984eb1e383b8fb0b3a73887a687b7d8f729db9b2b20b4cc6');
    expect(contentHash(items)).toBe('59b6a42a6e4ba4fb96a58d62a7d6df3bb1ec06c22adfc83eed7515f32492c982');
  });

  it('EXP-14 a rebuild takes the same number of statements for one order and for many', async () => {
    const count = async (live: string) =>
      inTenant(async (tx) => {
        const query = vi.spyOn(pgClient(tx), 'query');
        try {
          const items = await h.app.get(SnapshotBuilder).build(tx, { tenantId: world.a.id }, live, null);
          return { orders: items.length, statements: query.mock.calls.length };
        } finally {
          query.mockRestore();
        }
      });
    const wards = (await admin.query<{ code: string }>("SELECT w.code FROM admin_wards w JOIN admin_unit_datasets d ON d.version = w.dataset_version WHERE d.is_active AND w.province_code = '01' ORDER BY w.code LIMIT 20")).rows;
    const one = await count(await livestream('Một đơn', [{ ...MIXED[0]!, id: 101, items: [shirt(1011)] }]));
    const many = await count(await livestream('Hai mươi đơn', wards.map((w, n) => ({ ...MIXED[0]!, id: 201 + n, at: n, shipTo: { ...HANOI, wardCode: w.code }, items: [shirt(2010 + n)] }))));
    expect([one.orders, many.orders]).toEqual([1, 20]);
    expect(one.statements).toBeGreaterThan(0);
    expect(many.statements).toBe(one.statements);
  });
});
