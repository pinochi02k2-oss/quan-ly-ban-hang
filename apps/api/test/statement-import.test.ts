import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RefreshOrderSummaries } from '../src/modules/orders/application/use-cases';
import { ImportBankStatement } from '../src/modules/payments/application/reconciliation';
import { parseGenericCsv } from '../src/modules/payments/domain/bank-statement';
import { orderRef } from '../src/modules/payments/domain/vietqr';
import { FROM_REQUEST } from './support/audit-trace';
import { authFor } from './support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

const DAY = 86_400_000;
/** Line n of the statement is dated n seconds after noon, Vietnam time, so a value on the wrong line shows. */
const NOON = Date.UTC(2026, 11, 10, 5);
const lineTime = (n: number) => NOON + n * 1000;

interface HandPayment {
  order: string;
  amount: number;
  /** Epoch milliseconds; .001 is a microsecond. */
  at?: number;
  method?: string;
  by?: 'owner' | 'admin';
  status?: 'PENDING' | 'VERIFIED' | 'REJECTED';
}
/** Payments that staff recorded by hand before the statement arrived. */
const HAND: Record<string, HandPayment> = {
  a1: { order: 'A', amount: 100_000, at: NOON - DAY },
  a2: { order: 'A', amount: 100_000, by: 'owner' },
  a3: { order: 'A', amount: 123_000 },
  e1: { order: 'E', amount: 111_000, at: lineTime(7) - 2 * DAY }, // the first moment that any line without a reference looks at
  f1: { order: 'F', amount: 222_000 },
  g1: { order: 'G', amount: 222_000 },
  h1: { order: 'H', amount: 333_000, at: lineTime(16) - 2 * DAY - 0.001 },
  i1: { order: 'I', amount: 444_000, method: 'CASH', by: 'owner' },
  j1: { order: 'J', amount: 555_000, at: lineTime(19) - 2 * DAY },
  k1: { order: 'K', amount: 656_000, at: lineTime(20) + 2 * DAY },
  k2: { order: 'K', amount: 666_000, at: lineTime(21) + 2 * DAY + 0.001 },
  l1: { order: 'L', amount: 88_000 },
  m1: { order: 'M', amount: 99_000 },
  n1: { order: 'N', amount: 77_000, status: 'VERIFIED' },
  o1: { order: 'O', amount: 66_000, status: 'REJECTED' },
  p1: { order: 'P', amount: 888_000, at: lineTime(33) + 2 * DAY }, // the last such moment
};

/** A description that array and JSON transports get wrong easily, longer than the 500 characters kept, cut inside an emoji. */
const ODD = `{NULL,"a\\b"} 'x'; ${'ệ'.repeat(481)}🙂 cut`;
/** Half an emoji has no UTF-8 form: U+FFFD is stored. */
const utf8 = (s: string) => Buffer.from(s).toString();

/** [line, amount, description ({X}: the reference of order X), outcome]. The outcome names the order and the payment; +n is recorded from line n. */
const LINES: [number, number, string, string | null][] = [
  [2, 100_000, 'CK LSC {A} CAM ON', 'PROPOSED ORDER_REF A a1'], // the oldest open payment first
  [3, 100_000, 'ct den lsc-{a}', 'PROPOSED ORDER_REF A a2'],
  [4, 100_000, 'LSC {A}', 'PROPOSED ORDER_REF A +4'], // none left: recorded from the line
  [5, 50_000, 'LSC {B}', 'PROPOSED ORDER_REF B +5'],
  [6, 50_000, 'LSC {B}', 'PROPOSED ORDER_REF B +6'], // the payment of line 5 belongs to line 5
  [7, 111_000, 'CHUYEN TIEN', 'PROPOSED AMOUNT_TIME E e1'],
  [8, 111_000, 'LSC {E}', 'PROPOSED ORDER_REF E +8'], // e1 belongs to line 7
  [9, 222_000, 'CHUYEN TIEN', 'UNMATCHED AMBIGUOUS'], // f1 or g1
  [10, 222_000, 'LSC {F}', 'PROPOSED ORDER_REF F f1'],
  [11, 222_000, 'CHUYEN TIEN', 'PROPOSED AMOUNT_TIME G g1'], // only g1 is left
  [12, 222_000, 'CHUYEN TIEN', 'UNMATCHED'],
  [13, 40_000, 'LSC FFFFFFFFFF', 'MISMATCH ORDER_REF_UNKNOWN'],
  [14, 45_000, 'LSC {C}', 'MISMATCH ORDER_CANCELLED C'],
  [15, 46_000, 'LSC {D}', 'MISMATCH ORDER_REF_AMBIGUOUS'],
  [16, 333_000, 'CHUYEN TIEN', 'UNMATCHED'], // a microsecond before the window
  [17, 444_000, 'CHUYEN TIEN', 'UNMATCHED'], // cash is not a bank transfer
  [18, 444_000, 'LSC {I}', 'PROPOSED ORDER_REF I i1'], // with a reference any method will do
  [19, 555_000, 'CHUYEN TIEN', 'PROPOSED AMOUNT_TIME J j1'], // the first moment of the window
  [20, 656_000, 'CHUYEN TIEN', 'PROPOSED AMOUNT_TIME K k1'], // the last one
  [21, 666_000, 'CHUYEN TIEN', 'UNMATCHED'], // a microsecond after it
  [22, 51_000, 'LSC {B}', null], // the bank reference of line 5 again
  [23, 88_000, 'LSC {L}', null], // imported before
  [24, -50_000, 'PHI DICH VU', null], // a debit
  [25, 88_000, 'LSC {L}', 'PROPOSED ORDER_REF L +25'], // l1 belongs to a line of the earlier statement
  [26, 99_000, 'LSC {M}', 'PROPOSED ORDER_REF M m1'], // free again: that proposal was rejected
  [27, 77_000, 'LSC {N}', 'PROPOSED ORDER_REF N +27'], // n1 is verified
  [28, 66_000, 'LSC {O}', 'PROPOSED ORDER_REF O +28'], // o1 is rejected
  [29, 123_000, 'CHUYEN TIEN', 'PROPOSED AMOUNT_TIME A a3'],
  [30, 123_000, 'LSC {A}', 'PROPOSED ORDER_REF A +30'], // a3 belongs to line 29
  [31, 777_000, ODD, 'UNMATCHED'], // no bank reference
  [32, 777_000, ODD, null], // the same transfer again
  [33, 888_000, 'CHUYEN TIEN', 'PROPOSED AMOUNT_TIME P p1'], // its bank reference is the word NULL
  [34, 999_999_999_999_999, 'LSC {Q}', 'PROPOSED ORDER_REF Q +34'], // its bank reference ends in half an emoji
];

/** [net verified, COD, status, reasons] of an order after the import; the merchandise total is 800,000 everywhere. */
type Money4 = [string, string, string, string];
const PENDING_ONLY: Money4 = ['0', '800000', 'PAYMENT_REVIEW_REQUIRED', 'COD_FULL_UNPAID,PENDING_TXN_IGNORED'];
/** Two payments of one amount and method within ten minutes, one of them without a bank reference (D-2). */
const TWICE: Money4 = ['0', '800000', 'PAYMENT_REVIEW_REQUIRED', 'COD_FULL_UNPAID,PENDING_TXN_IGNORED,SUSPECTED_DUPLICATE'];

describe('bank statement import, many lines at once (REC-10 to REC-13, REC-15 to REC-17)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let tokens: { owner: string; staff: string; admin: string };
  let customerId: string;
  let variantId: string;
  const names = new Map<string, string>(); // id → label
  const name = (id: string | null) => (id === null ? '-' : (names.get(id) ?? id));

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'stm');
    h = await createHarness();
    const t = world.a.id;
    // The importer of the statements: order_staff + finance_reviewer.
    await admin.query("INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) SELECT $1, $2, id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [t, world.a.staff.membershipId]);
    tokens = {
      owner: (await login(h, world.a.owner, world.a.slug)).accessToken,
      staff: (await login(h, world.a.staff, world.a.slug)).accessToken,
      admin: (await login(h, world.a.admin, world.a.slug)).accessToken,
    };
    for (const who of ['owner', 'staff', 'admin'] as const) names.set(world.a[who].id, who);
    const one = async (sql: string, params: unknown[]) => (await admin.query<{ id: string }>(`${sql} RETURNING id`, params)).rows[0]!.id;
    customerId = await one("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'Chị Ngọc')", [t]);
    const productId = await one("INSERT INTO products (tenant_id, name) VALUES ($1, 'Áo')", [t]);
    variantId = await one("INSERT INTO product_variants (tenant_id, product_id, sku, price, sellable_qty) VALUES ($1, $2, 'AO', 800000, 1000)", [t, productId]);
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const order = async (label: string, p: { id?: string; cancelled?: boolean } = {}): Promise<string> => {
    const id = p.id ?? randomUUID();
    const t = world.a.id;
    // One statement, so one transaction: a line is stored together with its order (0063).
    await admin.query(
      `WITH o AS (INSERT INTO orders (tenant_id, id, customer_id, source, status, cancelled_at) VALUES ($1, $2, $3, 'MANUAL', $4, $5) RETURNING id)
       INSERT INTO order_items (tenant_id, order_id, variant_id, sku, product_name, quantity, unit_price) SELECT $1, o.id, $6, 'AO', 'Áo', 1, 800000 FROM o`,
      [t, id, customerId, p.cancelled ? 'CANCELLED' : 'DRAFT', p.cancelled ? new Date() : null, variantId],
    );
    names.set(id, label);
    return id;
  };
  const upload = (rows: string[], token = tokens.staff) =>
    h
      .http()
      .post('/reconciliation/statements')
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ format: 'GENERIC_CSV', filename: 'sao-ke.csv', content: ['date,amount,description,reference', ...rows].join('\n') })
      .then((r) => r);
  const setPolicy = async (value: { autoMatchExactReference: boolean; autoVerifyExactMatch: boolean }): Promise<number> => {
    const p = await h.http().post('/policies/reconciliation/versions').set(bearer(tokens.admin)).send({ value, reason: 'Theo quyết định của chủ shop' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(p.body as { id: string }).id}/approve`).set(bearer(tokens.owner))).status).toBe(200);
    return (p.body as { version: number }).version;
  };
  const quote = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const row = (at: number, amount: number, description: string, bankRef: string) => `${new Date(at).toISOString()},${amount},${quote(description)},${bankRef}`;
  const lastAudit = async () => (await admin.query<{ seq: number }>('SELECT coalesce(max(seq), 0)::int AS seq FROM audit_logs WHERE tenant_id = $1', [world.a.id])).rows[0]!.seq;

  /** Orders, hand payments, an earlier statement and the statement itself; amounts differ per round, because amount-and-time lines search the whole shop. */
  const importMixed = async (round: number) => {
    const t = world.a.id;
    const amount = (n: number) => (n < 0 ? n : n === 999_999_999_999_999 ? n - round : n + round);
    const orders: Record<string, string> = {};
    const twin = randomBytes(5).toString('hex');
    const twinId = () => `${twin.slice(0, 8)}-${twin.slice(8)}00-4000-8000-${randomBytes(6).toString('hex')}`;
    for (const label of 'ABEFGHIJ') orders[label] = await order(label);
    await h.app.get(RefreshOrderSummaries).execute(t); // these have a stored summary already; the others get their first one from the import
    for (const label of 'KLMNOPQ') orders[label] = await order(label);
    orders.C = await order('C', { cancelled: true });
    orders.D = await order('D', { id: twinId() });
    await order('D', { id: twinId() });
    const payments: Record<string, string> = {};
    for (const [label, p] of Object.entries(HAND)) {
      const status = p.status ?? 'PENDING';
      const id = (
        await admin.query<{ id: string }>(
          `INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, status, reconciliation_status, occurred_at, evidence_ref, recorded_by, verified_by, verified_at)
           VALUES ($1, $2, $3, $4::numeric, $5, 'PAYMENT', 'DEPOSIT', $6, $7, to_timestamp($8::numeric / 1000), 'by hand', $9, $10, $11) RETURNING id`,
          [t, orders[p.order], customerId, String(amount(p.amount)), p.method ?? 'BANK_TRANSFER', status, status === 'VERIFIED' ? 'MANUALLY_CONFIRMED' : 'UNRECONCILED', String(p.at ?? NOON), world.a[p.by ?? 'admin'].id, status === 'VERIFIED' ? world.a.owner.id : null, status === 'VERIFIED' ? new Date() : null],
        )
      ).rows[0]!.id;
      payments[label] = id;
      names.set(id, label);
    }
    const describeLine = (text: string) => text.replace(/\{([A-Q])\}/g, (_, o: string) => orderRef(orders[o]!)).replace(/\{([a-q])\}/g, (_, o: string) => orderRef(orders[o.toUpperCase()]!).toLowerCase());
    // Line keys sort in the opposite order of the lines, so matching in the order of the keys would show.
    const bankRef = (n: number): string => (n === 22 ? bankRef(5) : n === 23 ? `EARLIER${round}` : n === 31 || n === 32 ? '' : n === 33 && round === 0 ? 'NULL' : `FT${round}X${100 - n}${n === 34 ? '\ud83d' : ''}`);

    // An earlier statement, always without a policy to match, proposed l1 and m1; the owner rejected the proposal for m1.
    if (round > 0) await setPolicy({ autoMatchExactReference: false, autoVerifyExactMatch: false });
    const earlier = await upload([row(NOON, amount(88_000), describeLine('LSC {L}'), bankRef(23)), row(NOON, amount(99_000), describeLine('LSC {M}'), `EARLIER${round}M`)]);
    expect((earlier.body as { items: { transactionId: string }[] }).items.map((i) => name(i.transactionId))).toEqual(['l1', 'm1']);
    const rejected = await h.http().post(`/reconciliation/items/${(earlier.body as { items: { id: string }[] }).items[1]!.id}/reject`).set(bearer(tokens.owner)).send({ reason: 'Sai đơn' });
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);

    const rows = LINES.map(([n, a, text]) => row(lineTime(n === 32 ? 31 : n), amount(a), describeLine(text), bankRef(n)));
    return { orders, payments, amount, bankRef, describeLine, rows };
  };

  /** Everything the import wrote, with names instead of ids. */
  const state = async (runId: string, orders: string[], afterAudit: number) => {
    const t = world.a.id;
    const items = (
      await admin.query<Record<string, never>>(
        `SELECT line_no, line_key, bank_ref, amount::text, occurred_at, description, status, match_rule, note, order_id, transaction_id, created_transaction, decided_by, decided_at IS NOT NULL AS decided
           FROM reconciliation_items WHERE run_id = $1 ORDER BY line_no`,
        [runId],
      )
    ).rows as unknown as { line_no: number; line_key: string; bank_ref: string | null; amount: string; occurred_at: Date; description: string; status: string; match_rule: string | null; note: string | null; order_id: string | null; transaction_id: string | null; created_transaction: boolean; decided_by: string | null; decided: boolean }[];
    for (const i of items) if (i.created_transaction) names.set(i.transaction_id!, `+${i.line_no}`);
    const payments = (
      await admin.query<{ id: string }>(
        `SELECT id, order_id, customer_id, provider, provider_transaction_ref, provider_response_ref, amount::text, currency, method, type, purpose, status, reconciliation_status, occurred_at, original_transaction_id,
                transfer_group_id, evidence_ref, note, recorded_by, verified_by, verified_at IS NOT NULL AS verified FROM payment_transactions WHERE order_id = ANY($1)`,
        [orders],
      )
    ).rows;
    const ids = payments.map((p) => p.id);
    const events = (await admin.query<{ transaction_id: string }>("SELECT transaction_id, concat_ws(' ', coalesce(from_status, '-'), to_status, coalesce(from_reconciliation, '-'), to_reconciliation) AS change, actor_user_id AS actor, reason, evidence_ref FROM payment_transaction_events WHERE transaction_id = ANY($1) ORDER BY transaction_id, to_reconciliation DESC", [ids])).rows;
    const outbox = (await admin.query<{ topic: string; payload: { transactionId: string; orderId: string } }>("SELECT topic, payload, status FROM outbox_events WHERE tenant_id = $1 AND payload->>'transactionId' = ANY($2) AND topic <> 'payment.rejected'", [t, ids])).rows;
    const audit = (await admin.query<{ action: string; entity_id: string; actor_user_id: string; data: Record<string, unknown> }>('SELECT action, entity_type, entity_id, actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND seq > $2 ORDER BY seq', [t, afterAudit])).rows;
    const summaries = (await admin.query<{ order_id: string }>('SELECT * FROM order_payment_summaries WHERE order_id = ANY($1) ORDER BY order_id', [orders])).rows;
    return { items, payments, events, outbox, audit, summaries };
  };

  describe.each([
    { round: 0, policy: { autoMatchExactReference: false, autoVerifyExactMatch: false } },
    { round: 1, policy: { autoMatchExactReference: true, autoVerifyExactMatch: false } },
    { round: 2, policy: { autoMatchExactReference: true, autoVerifyExactMatch: true } },
  ])('auto-match $policy.autoMatchExactReference, auto-verify $policy.autoVerifyExactMatch', ({ round, policy }) => {
    it('REC-10 every line gets its outcome, and the items, payments, events, outbox, audit and summaries are exactly those of its outcome', async () => {
      const s = await importMixed(round);
      const version = policy.autoMatchExactReference ? await setPolicy(policy) : null;
      const before = await lastAudit();
      const res = await upload(s.rows);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      const body = res.body as { run: { id: string; lineCount: number; creditCount: number; proposedCount: number; duplicateCount: number }; items: Record<string, unknown>[] };
      const runId = body.run.id;
      const orders = Object.values(s.orders);
      const st = await state(runId, orders, before);

      // What the policy does with a payment that an exact reference matched: verified, unless the approving owner recorded it.
      const expected = LINES.filter(([, , , outcome]) => outcome !== null).map(([n, a, text, outcome]) => {
        const [status, second, ...rest] = outcome!.split(' ') as [string, string | undefined, ...string[]];
        const proposed = status === 'PROPOSED';
        const payment = proposed ? rest[1]! : null;
        const byReference = proposed && second === 'ORDER_REF';
        const verified = byReference && policy.autoVerifyExactMatch && HAND[payment!]?.by !== 'owner';
        return { n, amount: String(s.amount(a)), text: s.describeLine(text), status, rule: proposed ? second! : null, note: proposed ? null : (second ?? null), order: proposed ? rest[0]! : (rest[0] ?? null), payment, matched: byReference && policy.autoMatchExactReference, verified };
      });
      const parsed = new Map(parseGenericCsv(['date,amount,description,reference', ...s.rows].join('\n')).lines.map((l) => [l.lineNo, l]));
      const verifiedLines = expected.filter((e) => e.verified);

      expect(st.items.map((i) => ({ ...i, order_id: i.order_id && name(i.order_id), transaction_id: i.transaction_id && name(i.transaction_id), decided_by: i.decided_by && name(i.decided_by) }))).toEqual(
        expected.map((e) => ({
          line_no: e.n,
          line_key: utf8(parsed.get(e.n)!.lineKey),
          bank_ref: utf8(s.bankRef(e.n)) || null,
          amount: e.amount,
          occurred_at: new Date(lineTime(e.n)),
          description: utf8(e.text.slice(0, 500)),
          status: e.verified ? 'CONFIRMED' : e.status,
          match_rule: e.rule,
          note: e.verified ? 'AUTO_VERIFIED_BY_POLICY' : e.note,
          order_id: e.order,
          transaction_id: e.payment,
          created_transaction: e.payment?.startsWith('+') ?? false,
          decided_by: e.verified ? 'owner' : null,
          decided: e.verified,
        })),
      );
      expect(body.run).toMatchObject({ lineCount: LINES.length, creditCount: LINES.length - 1, proposedCount: expected.filter((e) => e.status === 'PROPOSED').length, duplicateCount: 3 });
      expect(body.items.map((i) => [i.lineNo, i.lineKey, i.amount, i.status, i.note, i.orderId && name(i.orderId as string), i.transactionId && name(i.transactionId as string)])).toEqual(
        st.items.map((i) => [i.line_no, i.line_key, i.amount, i.status, i.note, i.order_id && name(i.order_id), i.transaction_id && name(i.transaction_id)]),
      );

      // Payments: the ones recorded by hand keep their facts, each line without an open payment recorded one.
      const evidence = (n: number) => `statement:${runId}#line-${n}`;
      const evidenceOfMatch = (n: number) => utf8(`${evidence(n)}${s.bankRef(n) ? `:${s.bankRef(n)}` : ''}`);
      const lineOf = new Map(expected.filter((e) => e.payment).map((e) => [e.payment!, e]));
      const label = (rows: { id: string }[]) => Object.fromEntries(rows.map(({ id, ...r }) => [name(id), r]));
      const common = { customer_id: customerId, provider_response_ref: null, currency: 'VND', type: 'PAYMENT', original_transaction_id: null, transfer_group_id: null, note: null };
      const outcomeOf = (payment: string, was: { status: string; reconciliation_status: string; evidence_ref: string; verified_by: string | null }) => {
        const e = lineOf.get(payment);
        if (e?.verified) return { status: 'VERIFIED', reconciliation_status: 'MATCHED', evidence_ref: evidenceOfMatch(e.n), verified_by: world.a.owner.id, verified: true };
        if (e?.matched) return { ...was, reconciliation_status: 'MATCHED', evidence_ref: evidenceOfMatch(e.n), verified: false };
        return { ...was, verified: was.verified_by !== null };
      };
      const hand = Object.entries(HAND).map(([k, p]) => {
        const status = p.status ?? 'PENDING';
        const verified = status === 'VERIFIED';
        return [
          k,
          {
            ...common,
            order_id: s.orders[p.order],
            provider: 'MANUAL',
            provider_transaction_ref: null,
            amount: String(s.amount(p.amount)),
            method: p.method ?? 'BANK_TRANSFER',
            purpose: 'DEPOSIT',
            occurred_at: new Date(Math.floor(p.at ?? NOON)),
            recorded_by: world.a[p.by ?? 'admin'].id,
            ...outcomeOf(k, { status, reconciliation_status: verified ? 'MANUALLY_CONFIRMED' : 'UNRECONCILED', evidence_ref: 'by hand', verified_by: verified ? world.a.owner.id : null }),
          },
        ];
      });
      const created = expected
        .filter((e) => e.payment?.startsWith('+'))
        .map((e) => [
          e.payment!,
          {
            ...common,
            order_id: s.orders[e.order!],
            provider: 'BANK_STATEMENT',
            provider_transaction_ref: utf8(parsed.get(e.n)!.lineKey),
            amount: e.amount,
            method: 'BANK_TRANSFER',
            purpose: 'OTHER',
            occurred_at: new Date(lineTime(e.n)),
            recorded_by: world.a.staff.id,
            ...outcomeOf(e.payment!, { status: 'PENDING', reconciliation_status: 'UNRECONCILED', evidence_ref: evidence(e.n), verified_by: null }),
          },
        ]);
      expect(created).toHaveLength(9);
      expect(label(st.payments)).toEqual(Object.fromEntries([...hand, ...created]));

      // Events: one for a recorded payment, one for a payment the policy matched.
      const recordedEvent = (n: number) => ({ change: '- PENDING - UNRECONCILED', actor: 'staff', reason: 'recorded from bank statement', evidence_ref: evidence(n) });
      const policyEvent = (e: (typeof expected)[number]) => ({ change: `PENDING ${e.verified ? 'VERIFIED' : 'PENDING'} UNRECONCILED MATCHED`, actor: 'staff', reason: `${e.verified ? 'auto-verified' : 'auto-matched'} under policy reconciliation v${version}`, evidence_ref: evidenceOfMatch(e.n) });
      const eventsOf = new Map<string, unknown[]>();
      for (const { transaction_id, ...e } of st.events as unknown as { transaction_id: string; actor: string }[]) eventsOf.set(name(transaction_id), [...(eventsOf.get(name(transaction_id)) ?? []), { ...e, actor: name(e.actor) }]);
      expect(Object.fromEntries(eventsOf)).toEqual(
        Object.fromEntries(expected.filter((e) => e.payment && (e.payment.startsWith('+') || e.matched)).map((e) => [e.payment!, [...(e.payment!.startsWith('+') ? [recordedEvent(e.n)] : []), ...(e.matched ? [policyEvent(e)] : [])]])),
      );

      // Outbox and audit: what changed is announced and written down once.
      expect(st.outbox.map((o) => `${o.topic} ${name(o.payload.transactionId)} ${name(o.payload.orderId)} ${Object.keys(o.payload).length}`).sort()).toEqual(
        [...expected.filter((e) => e.payment?.startsWith('+')).map((e) => `payment.recorded ${e.payment} ${e.order} 2`), ...verifiedLines.map((e) => `payment.verified ${e.payment} ${e.order} 2`)].sort(),
      );
      expect(st.audit.map((a) => ({ ...a, entity_id: name(a.entity_id), actor_user_id: name(a.actor_user_id) }))).toEqual([
        ...verifiedLines.map((e) => ({
          action: 'payment.verified',
          entity_type: 'payment_transaction',
          entity_id: e.payment,
          actor_user_id: 'staff',
          data: { orderId: s.orders[e.order!], amount: e.amount, reconciliation: 'MATCHED', via: 'policy', policyVersion: version, verifiedBy: world.a.owner.id, reconciliationItemId: body.items.find((i) => i.lineNo === e.n)!.id, ...FROM_REQUEST },
        })),
        {
          action: 'reconciliation.statement_imported',
          entity_type: 'reconciliation_run',
          entity_id: runId,
          actor_user_id: 'staff',
          data: {
            format: 'GENERIC_CSV',
            fileSha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
            rows: LINES.length,
            credits: LINES.length - 1,
            proposed: body.run.proposedCount,
            duplicate: 3,
            autoMatched: expected.filter((e) => e.matched && !e.verified).length,
            autoVerified: verifiedLines.length,
            policyVersion: version,
            ...FROM_REQUEST,
          },
        },
      ]);

      // Money of every order the import touched.
      const expectedMoney: Record<string, Money4> = {
        ...Object.fromEntries('BEFGIJKMPQ'.split('').map((o) => [o, PENDING_ONLY])),
        ...Object.fromEntries('AL'.split('').map((o) => [o, TWICE])),
        N: [String(77_000 + round), String(723_000 - round), 'PAYMENT_REVIEW_REQUIRED', 'COD_REMAINING_BALANCE,PENDING_TXN_IGNORED,SUSPECTED_DUPLICATE'],
        O: ['0', '800000', 'PAYMENT_REVIEW_REQUIRED', 'COD_FULL_UNPAID,PENDING_TXN_IGNORED,REJECTED_TXN_IGNORED'],
      };
      const money = Object.fromEntries(
        (st.summaries as unknown as { order_id: string; net_verified_paid: string; final_cod: string; payment_status: string; reason_codes: string[]; merchandise_total: string }[]).map((r) => [name(r.order_id), [r.net_verified_paid, r.final_cod, r.payment_status, [...r.reason_codes].sort().join(',')]]),
      );
      if (!policy.autoVerifyExactMatch) expect(money).toMatchObject(expectedMoney);
      else {
        // a1, +4 and +30 of A are verified; a2 (recorded by the approving owner) and a3 (amount and time only) are not.
        const paidA = 100_002 + 100_002 + 123_002;
        expect(money.A).toEqual([String(paidA), String(800_000 - paidA), 'PAYMENT_REVIEW_REQUIRED', expect.stringContaining('PENDING_TXN_IGNORED')]);
        expect(money.B).toEqual(['100004', '699996', 'PARTIALLY_PAID', 'COD_REMAINING_BALANCE']);
        expect(money.G).toEqual(PENDING_ONLY);
        expect(money.Q).toEqual(['999999999999997', '0', 'PAYMENT_REVIEW_REQUIRED', expect.stringContaining('OVERPAYMENT_DETECTED')]);
      }
      // The stored summaries are the ones a recalculation of each order gives.
      const stored = (rows: unknown[]) => (rows as { computed_at: Date; final_cod: string; order_id: string }[]).filter((r) => name(r.order_id) !== 'H').map(({ computed_at: _at, ...r }) => r);
      await h.app.get(RefreshOrderSummaries).execute(world.a.id);
      const again = (await admin.query('SELECT * FROM order_payment_summaries WHERE order_id = ANY($1) ORDER BY order_id', [orders])).rows as { order_id: string }[];
      expect(stored(st.summaries)).toEqual(stored(again.filter((r) => st.summaries.some((x) => x.order_id === r.order_id))));

      const chain = await h.http().get('/audit-logs/verify').set(bearer(tokens.owner));
      expect(chain.body, JSON.stringify(chain.body)).toMatchObject({ ok: true });
    });
  });

  it('REC-11 the number of statements does not depend on the number of lines (default policy)', async () => {
    await setPolicy({ autoMatchExactReference: false, autoVerifyExactMatch: false });
    const auth = await authFor(admin, world.a.id, world.a.staff);
    const count = async (n: number, base: number) => {
      const rows: string[] = [];
      for (let i = 0; i < n; i++) {
        const id = await order(`count-${base}-${i}`);
        rows.push(row(NOON, 60_000 + i, `LSC ${orderRef(id)}`, `CNT${base}R${i}`), row(NOON, 1_000_000 * base + i, 'CHUYEN TIEN', `CNT${base}A${i}`), row(NOON, 61_000, 'LSC EEEEEEEEEE', `CNT${base}U${i}`));
      }
      // One payment by hand for the amount-and-time lines, so that kind is matched too.
      await admin.query(
        "INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, status, reconciliation_status, occurred_at, evidence_ref, recorded_by) SELECT $1, id, $2, $3::numeric, 'BANK_TRANSFER', 'PAYMENT', 'DEPOSIT', 'PENDING', 'UNRECONCILED', $4, 'by hand', $5 FROM orders WHERE tenant_id = $1 ORDER BY id LIMIT 1",
        [world.a.id, customerId, String(1_000_000 * base), new Date(NOON), world.a.admin.id],
      );
      const query = vi.spyOn(pg.Client.prototype, 'query');
      try {
        const r = await h.app.get(ImportBankStatement).execute(auth, { format: 'GENERIC_CSV', filename: 'x.csv', content: ['date,amount,description,reference', ...rows].join('\n') });
        return { proposed: r.run.proposedCount, statements: query.mock.calls.length };
      } finally {
        query.mockRestore();
      }
    };
    const few = await count(1, 7);
    const many = await count(40, 8);
    expect([few.proposed, many.proposed]).toEqual([2, 41]);
    expect(many.statements).toBe(few.statements);
  });

  it('REC-12 a statement without a new credit line is stored with its counts and changes nothing else', async () => {
    const before = await lastAudit();
    const payments = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM payment_transactions WHERE tenant_id = $1', [world.a.id])).rows[0]!.n;
    const n = await payments();
    const known = row(NOON, 70_000, 'KHONG RO', 'KNOWN1');
    expect((await upload([known])).status).toBe(201);
    for (const [rows, counts] of [
      [[row(NOON, -1_000, 'PHI', 'DEBIT1')], { lineCount: 1, creditCount: 0, proposedCount: 0, duplicateCount: 0 }],
      [[known, row(NOON, -1_000, 'PHI', 'DEBIT2')], { lineCount: 2, creditCount: 1, proposedCount: 0, duplicateCount: 1 }],
    ] as const) {
      const res = await upload([...rows]);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect((res.body as { run: object }).run).toMatchObject(counts);
      expect((res.body as { items: unknown[] }).items).toEqual([]);
    }
    expect(await payments()).toBe(n);
    expect((await admin.query('SELECT action FROM audit_logs WHERE tenant_id = $1 AND seq > $2 ORDER BY seq', [world.a.id, before])).rows).toEqual(Array(3).fill({ action: 'reconciliation.statement_imported' }));
  });

  it('REC-13 a line whose bank reference staff already recorded as a statement payment refuses the whole file (409 DUPLICATE_PROVIDER_REF); nothing is stored', async () => {
    const [o1, o2] = [await order('dup-1'), await order('dup-2')];
    const by = await h
      .http()
      .post(`/orders/${o2}/payments`)
      .set(bearer(tokens.owner))
      .set('Idempotency-Key', randomUUID())
      .send({ amount: '30000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', provider: 'BANK_STATEMENT', providerRef: 'ref:TAKEN1', occurredAt: new Date(NOON).toISOString() });
    expect(by.status, JSON.stringify(by.body)).toBe(201);
    const before = await lastAudit();
    const res = await upload([row(NOON, 20_000, `LSC ${orderRef(o1)}`, 'FREE1'), row(NOON, 20_000, `LSC ${orderRef(o2)}`, 'TAKEN1')]);
    expect([res.status, res.body.code, res.body.meta?.provider ?? res.body.provider]).toEqual([409, 'DUPLICATE_PROVIDER_REF', 'BANK_STATEMENT']);
    expect((await admin.query("SELECT 1 FROM reconciliation_items WHERE tenant_id = $1 AND line_key IN ('ref:FREE1', 'ref:TAKEN1')", [world.a.id])).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM payment_transactions WHERE order_id = $1', [o1])).rowCount).toBe(0);
    expect(await lastAudit()).toBe(before);
  });

  /** A pending bank transfer recorded by hand; returns its id. */
  const transfer = async (orderId: string, amount: number, by: pg.Pool | pg.PoolClient = admin) =>
    (
      await by.query<{ id: string }>(
        `INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, occurred_at, evidence_ref, recorded_by)
         VALUES ($1, $2, $3, $4::numeric, 'BANK_TRANSFER', 'PAYMENT', 'DEPOSIT', $5, 'by hand', $6) RETURNING id`,
        [world.a.id, orderId, customerId, String(amount), new Date(NOON), world.a.admin.id],
      )
    ).rows[0]!.id;
  /**
   * Runs `during` while another transaction holds the order; `waiting(n)` returns once n sessions wait for it, also one behind the
   * other. The order is released after 20 s at the latest: an import that waits for it unexpectedly fails the test, it does not block the run.
   */
  const holding = async (orderId: string, during: (writer: pg.PoolClient, waiting: (n: number) => Promise<void>) => Promise<void>) => {
    const writer = await admin.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE', [orderId]);
      const holder = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const waiting = async (n: number) => {
        const deadline = Date.now() + 15_000;
        const waiters = `WITH RECURSIVE w AS (SELECT pid FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))
                         UNION SELECT a.pid FROM pg_stat_activity a JOIN w ON w.pid = ANY (pg_blocking_pids(a.pid))) SELECT count(*)::int AS n FROM w`;
        while ((await admin.query<{ n: number }>(waiters, [holder])).rows[0]!.n < n) {
          if (Date.now() > deadline) throw new Error(`fewer than ${n} sessions wait for the order`);
          await new Promise((r) => setTimeout(r, 10));
        }
      };
      const tooLong = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('the import still waits for the held order')), 20_000).unref());
      await Promise.race([during(writer, waiting), tooLong]);
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK').catch(() => undefined);
      writer.release();
    }
  };
  const outcomes = (res: { status: number; body: unknown }) => {
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return (res.body as { items: { status: string; note: string | null; transactionId: string | null }[] }).items.map((i) => [i.status, i.note, i.transactionId]);
  };

  it('REC-15 a payment decided while the import waits for its order is not proposed: the payments are read again, and the one that is open now is taken', async () => {
    const [o1, o2] = [await order('wait-1'), await order('wait-2')];
    const p1 = await transfer(o1, 31_000);
    let p2 = '';
    let importing!: ReturnType<typeof upload>;
    await holding(o1, async (writer, waiting) => {
      importing = upload([row(NOON, 31_000, 'CHUYEN TIEN', 'WAIT1')]);
      await waiting(1);
      await writer.query("UPDATE payment_transactions SET status = 'REJECTED' WHERE id = $1", [p1]);
      p2 = await transfer(o2, 31_000, writer);
    });
    expect(outcomes(await importing)).toEqual([['PROPOSED', null, p2]]);
  });

  it('REC-15 the same for a line that names its order: the payment is rejected while the import waits, so the line records a new one', async () => {
    const o = await order('wait-3');
    const p = await transfer(o, 34_000);
    let importing!: ReturnType<typeof upload>;
    await holding(o, async (writer, waiting) => {
      importing = upload([row(NOON, 34_000, `LSC ${orderRef(o)}`, 'WAIT3')]);
      await waiting(1);
      await writer.query("UPDATE payment_transactions SET status = 'REJECTED' WHERE id = $1", [p]);
    });
    expect(outcomes(await importing)).toEqual([['PROPOSED', null, expect.not.stringMatching(p)]]);
  });

  it('REC-16 two imports at once that both find the same transfer by amount and time: one proposes it, the other finds it taken, and both answer', async () => {
    const o = await order('both');
    const p = await transfer(o, 32_000);
    let both!: ReturnType<typeof upload>[];
    await holding(o, async (_writer, waiting) => {
      both = ['BOTH1', 'BOTH2'].map((ref) => upload([row(NOON, 32_000, 'CHUYEN TIEN', ref)]));
      await waiting(2);
    });
    expect((await Promise.all(both)).map(outcomes).sort()).toEqual([[['PROPOSED', null, p]], [['UNMATCHED', null, null]]]);
  });

  it('REC-17 a line that was imported before does not make the import wait for the order it names', async () => {
    const [o1, o2] = [await order('again-1'), await order('again-2')];
    const known = row(NOON, 33_000, `LSC ${orderRef(o1)}`, 'AGAIN1');
    expect((await upload([known])).status).toBe(201);
    await holding(o1, async () => {
      expect(outcomes(await upload([known, row(NOON, 33_000, `LSC ${orderRef(o2)}`, 'AGAIN2')]))).toEqual([['PROPOSED', null, expect.any(String)]]);
    });
  });
});
