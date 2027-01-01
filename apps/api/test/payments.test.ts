import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PaymentRepository } from '../src/modules/payments/application/ports';
import { Idempotency } from '../src/shared/application/idempotency';
import { Db } from '../src/shared/infrastructure/db/db';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

interface Financial {
  merchandiseTotal: string;
  netVerifiedPaid: string;
  finalCod: string;
  paymentStatus: string;
  blocksSubmission: boolean;
  reasonCodes: string[];
}
interface PaymentResult {
  transaction: { id: string; status: string; reconciliationStatus: string; events: { toStatus: string }[] };
  financial: Financial;
}

/** End-to-end ledger behaviour through the API (FINANCIAL_AND_COD_RULES §3–§6, directive §8). */
describe('payment ledger (L-1..L-7, COD-01..08 through the API)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string; // shop_owner: payments.verify + payments.reverse
  let staff: string; // order_staff: payments.record only
  let customerId: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'pay');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    customerId = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Anh Long' })).body as { id: string }).id;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });
  afterEach(() => vi.restoreAllMocks());

  /** An order whose merchandise total is exactly `total` (one unit at that price). */
  const order = async (total = '800000'): Promise<string> => {
    const sku = `P-${randomUUID().slice(0, 8)}`;
    const p = await h.http().post('/products').set(bearer(owner)).send({ name: sku, variants: [{ sku, price: total, sellableQty: 5 }] });
    const variantId = (p.body as { variants: { id: string }[] }).variants[0]!.id;
    const o = await h
      .http()
      .post('/orders')
      .set(bearer(owner))
      .set('Idempotency-Key', randomUUID())
      .send({ customerId, items: [{ variantId, quantity: 1 }] });
    expect(o.status, JSON.stringify(o.body)).toBe(201);
    return (o.body as { id: string }).id;
  };
  const record = (orderId: string, body: object, token = staff) =>
    h
      .http()
      .post(`/orders/${orderId}/payments`)
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString(), ...body });
  const verify = (id: string, token = owner) => h.http().post(`/payments/${id}/verify`).set(bearer(token)).send({ evidenceRef: 'sao-ke-2026-11-27.pdf#line-12' });
  const summary = async (orderId: string) => (await h.http().get(`/orders/${orderId}/financial-summary`).set(bearer(owner))).body as Financial & { countedTransactionIds: string[] };
  const recordAndVerify = async (orderId: string, body: object) => {
    const r = await record(orderId, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const v = await verify((r.body as PaymentResult).transaction.id);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    return v.body as PaymentResult;
  };

  it('PAY-01 a recorded payment is PENDING and never reduces COD (COD-04, Rule D)', async () => {
    const o = await order();
    const r = await record(o, { amount: '200000' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const res = r.body as PaymentResult;
    expect(res.transaction).toMatchObject({ status: 'PENDING', reconciliationStatus: 'UNRECONCILED' });
    expect(res.transaction.events.map((e) => e.toStatus)).toEqual(['PENDING']);
    expect(res.financial).toMatchObject({ finalCod: '800000', paymentStatus: 'PAYMENT_REVIEW_REQUIRED', blocksSubmission: true });
    const projection = await admin.query('SELECT final_cod::text AS cod, payment_status FROM order_payment_summaries WHERE order_id = $1', [o]);
    expect(projection.rows[0]).toEqual({ cod: '800000', payment_status: 'PAYMENT_REVIEW_REQUIRED' });
  });

  it('PAY-02 verified deposit → remaining balance (COD-01); fully paid → COD 0 (COD-02); unpaid → full (COD-03)', async () => {
    const unpaid = await order();
    expect(await summary(unpaid)).toMatchObject({ finalCod: '800000', paymentStatus: 'UNPAID' });
    const deposit = await order();
    const d = await recordAndVerify(deposit, { amount: '200000' });
    expect(d.transaction).toMatchObject({ status: 'VERIFIED', reconciliationStatus: 'MANUALLY_CONFIRMED' });
    expect(d.financial).toMatchObject({ netVerifiedPaid: '200000', finalCod: '600000', paymentStatus: 'DEPOSIT_PAID', blocksSubmission: false });
    const full = await order();
    const f = await recordAndVerify(full, { amount: '800000', purpose: 'FULL' });
    expect(f.financial).toMatchObject({ finalCod: '0', paymentStatus: 'FULLY_PAID' });
    expect(f.financial.reasonCodes).toContain('COD_ZERO_FULLY_PAID');
    const projection = await admin.query('SELECT final_cod::text AS cod FROM order_payment_summaries WHERE order_id = $1', [full]);
    expect(projection.rows[0]).toEqual({ cod: '0' });
  });

  it('PAY-03 separation of duties: the recorder cannot verify; staff without payments.verify cannot either (L-4)', async () => {
    const o = await order();
    const mine = (await record(o, { amount: '100000' }, owner)).body as PaymentResult;
    const self = await verify(mine.transaction.id, owner);
    expect(self.status).toBe(403);
    expect(self.body.code).toBe('SEPARATION_OF_DUTIES');
    expect((await verify(mine.transaction.id, staff)).status).toBe(403);
    // The database refuses it even if application code were bypassed.
    await expect(admin.query("UPDATE payment_transactions SET status = 'VERIFIED', verified_by = recorded_by, verified_at = now() WHERE id = $1", [mine.transaction.id])).rejects.toMatchObject({
      code: '23514',
    });
  });

  it('PAY-04 a provider reference is recorded once per shop (L-2, COD-05)', async () => {
    const o = await order();
    const ref = `FT${Date.now()}`;
    const first = await recordAndVerify(o, { amount: '200000', provider: 'VCB', providerRef: ref });
    expect(first.financial.finalCod).toBe('600000');
    const dup = await record(o, { amount: '200000', provider: 'VCB', providerRef: ref });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DUPLICATE_PROVIDER_REF');
    expect((await summary(o)).finalCod).toBe('600000');
    // Same ref at another provider is a different transaction.
    expect((await record(o, { amount: '1000', provider: 'MOMO', providerRef: ref })).status).toBe(201);
  });

  it('PAY-05 refunds: pending refund blocks; verified refund reduces net (COD-07); reversal to zero (COD-06); never above the payment (L-7)', async () => {
    const o = await order();
    const pay = await recordAndVerify(o, { amount: '800000', purpose: 'FULL' });
    const refund = (body: object) =>
      h
        .http()
        .post(`/payments/${pay.transaction.id}/refunds`)
        .set(bearer(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'Thiếu size', ...body });
    const tooMuch = await refund({ amount: '800001' });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body.code).toBe('REFUND_EXCEEDS_PAYMENT');
    const r = await refund({ amount: '100000' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((r.body as PaymentResult).financial).toMatchObject({ paymentStatus: 'REFUND_PENDING', blocksSubmission: true, finalCod: '0' });
    // The owner recorded the refund, so someone else must verify it: give the staff member a finance role.
    const fin = await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [world.a.id]);
    await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [world.a.id, world.a.staff.membershipId, fin.rows[0]!.id]);
    const reviewer = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const v = await verify((r.body as PaymentResult).transaction.id, reviewer);
    expect(v.status, JSON.stringify(v.body)).toBe(200);
    expect((v.body as PaymentResult).financial).toMatchObject({ netVerifiedPaid: '700000', finalCod: '100000', paymentStatus: 'PARTIALLY_REFUNDED' });
    // Remaining refundable is 700,000; a direct insert above it is refused by the database too.
    await expect(
      admin.query(
        "INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, occurred_at, recorded_by, original_transaction_id) VALUES ($1, $2, $3, 700001, 'CASH', 'REFUND', 'OTHER', now(), $4, $5)",
        [world.a.id, o, customerId, world.a.owner.id, pay.transaction.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const rev = await refund({ type: 'REVERSAL', amount: '700000' });
    expect(rev.status).toBe(201);
    const v2 = await verify((rev.body as PaymentResult).transaction.id, reviewer);
    expect((v2.body as PaymentResult).financial).toMatchObject({ netVerifiedPaid: '0', finalCod: '800000', paymentStatus: 'REFUNDED' });
  });

  it('PAY-06 the ledger is append-only: facts cannot change, statuses move only forward, and every change has an event (L-1)', async () => {
    const o = await order();
    const p = await recordAndVerify(o, { amount: '300000' });
    const id = p.transaction.id;
    await expect(admin.query('UPDATE payment_transactions SET amount = 1 WHERE id = $1', [id])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('UPDATE payment_transactions SET order_id = $2 WHERE id = $1', [id, await order()])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE payment_transactions SET status = 'PENDING' WHERE id = $1", [id])).rejects.toMatchObject({ code: '23000' });
    const again = await verify(id);
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('PAYMENT_NOT_PENDING');
    const events = await admin.query<{ to_status: string }>('SELECT to_status FROM payment_transaction_events WHERE transaction_id = $1 ORDER BY created_at', [id]);
    expect(events.rows.map((e) => e.to_status)).toEqual(['PENDING', 'VERIFIED']);
    const grants = await admin.query("SELECT has_table_privilege('lsc_app', 'payment_transactions', 'DELETE') AS d, has_table_privilege('lsc_app', 'payment_transaction_events', 'UPDATE') AS u");
    expect(grants.rows[0]).toEqual({ d: false, u: false });
  });

  it('PAY-07 a rejected payment is ignored; overpayment is flagged for review (COD-08)', async () => {
    const o = await order();
    const r = await record(o, { amount: '200000' });
    const rejected = await h.http().post(`/payments/${(r.body as PaymentResult).transaction.id}/reject`).set(bearer(owner)).send({ reason: 'Không thấy trong sao kê' });
    expect(rejected.status).toBe(200);
    expect((rejected.body as PaymentResult).financial).toMatchObject({ finalCod: '800000', paymentStatus: 'UNPAID' });
    const over = await recordAndVerify(o, { amount: '900000', purpose: 'FULL' });
    expect(over.financial).toMatchObject({ finalCod: '0', paymentStatus: 'PAYMENT_REVIEW_REQUIRED', blocksSubmission: true });
    expect(over.financial.reasonCodes).toContain('OVERPAYMENT_DETECTED');
  });

  it('PAY-08 an order holding money cannot be cancelled until it is refunded (FR-ORD-4)', async () => {
    const o = await order();
    await recordAndVerify(o, { amount: '200000' });
    const version = ((await h.http().get(`/orders/${o}`).set(bearer(owner))).body as { version: number }).version;
    const cancel = await h.http().post(`/orders/${o}/cancel`).set(bearer(owner)).set('If-Match', `"${version}"`).send({ reason: 'x' });
    expect(cancel.status).toBe(409);
    expect(cancel.body.code).toBe('ORDER_HAS_PAYMENTS');
    expect(cancel.body.meta?.netVerifiedPaid ?? cancel.body.netVerifiedPaid).toBe('200000');
  });

  it('PAY-09 recording needs an Idempotency-Key and replays the first result (L-3); JSON numbers are refused (ADR-003)', async () => {
    const o = await order();
    const key = randomUUID();
    // The same key must come with the same body (a different body is a client error, not a replay).
    const body = { amount: '50000', method: 'CASH', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() };
    const send = () => h.http().post(`/orders/${o}/payments`).set(bearer(staff)).set('Idempotency-Key', key).send(body);
    const a = await send();
    const b = await send();
    expect(a.status).toBe(201);
    expect(b.headers['idempotent-replayed']).toBe('true');
    expect((b.body as PaymentResult).transaction.id).toBe((a.body as PaymentResult).transaction.id);
    expect((await admin.query('SELECT 1 FROM payment_transactions WHERE order_id = $1', [o])).rowCount).toBe(1);
    expect((await h.http().post(`/orders/${o}/payments`).set(bearer(staff)).send({ amount: '1', method: 'CASH', purpose: 'OTHER', occurredAt: new Date().toISOString() })).status).toBe(400);
    expect((await record(o, { amount: 50000 })).status).toBe(400);
    expect((await record(o, { amount: '0' })).status).toBe(400);
    expect((await record(o, { amount: '1', occurredAt: new Date(Date.now() + 3_600_000).toISOString() })).status).toBe(400);
  });

  it('IDEM-08 one Idempotency-Key for the same payment on two orders: the second is a conflict, not lost behind the first answer', async () => {
    const [a, b, key] = [await order(), await order(), randomUUID()];
    const body = { amount: '50000', method: 'CASH', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() };
    const send = (orderId: string, k = key) => h.http().post(`/orders/${orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', k).send(body);
    const recorded = async () => (await admin.query<{ order_id: string }>('SELECT order_id FROM payment_transactions WHERE order_id = ANY($1)', [[a, b]])).rows.map((r) => r.order_id);
    const first = await send(a);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const other = await send(b);
    expect([other.status, other.body.code, other.headers['idempotent-replayed']]).toEqual([409, 'IDEMPOTENCY_CONFLICT', undefined]);
    expect(await recorded()).toEqual([a]);
    const replay = await send(a);
    expect([replay.headers['idempotent-replayed'], (replay.body as PaymentResult).transaction.id]).toEqual(['true', (first.body as PaymentResult).transaction.id]);
    expect((await send(b, randomUUID())).status).toBe(201);
    expect((await recorded()).sort()).toEqual([a, b].sort());
  });

  it('IDEM-08 one Idempotency-Key for the same refund of two payments: the second is a conflict, not lost behind the first answer', async () => {
    const paid = async () => (await recordAndVerify(await order(), { amount: '800000', purpose: 'FULL' })).transaction.id;
    const [a, b, key] = [await paid(), await paid(), randomUUID()];
    const body = { amount: '100000', method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'Thiếu size' };
    const send = (paymentId: string, k = key) => h.http().post(`/payments/${paymentId}/refunds`).set(bearer(owner)).set('Idempotency-Key', k).send(body);
    const refunded = async () => (await admin.query<{ p: string }>('SELECT original_transaction_id AS p FROM payment_transactions WHERE original_transaction_id = ANY($1)', [[a, b]])).rows.map((r) => r.p);
    const first = await send(a);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const other = await send(b);
    expect([other.status, other.body.code, other.headers['idempotent-replayed']]).toEqual([409, 'IDEMPOTENCY_CONFLICT', undefined]);
    expect(await refunded()).toEqual([a]);
    const replay = await send(a);
    expect([replay.headers['idempotent-replayed'], (replay.body as PaymentResult).transaction.id]).toEqual(['true', (first.body as PaymentResult).transaction.id]);
    expect((await send(b, randomUUID())).status).toBe(201);
    expect((await refunded()).sort()).toEqual([a, b].sort());
  });

  it.each(['its answer cannot be kept', 'the reply to its COMMIT is lost'] as const)('IDEM-12 a payment is stored, but %s: a repeat with the same key never records it again', async (what) => {
    const o = await order();
    const key = randomUUID();
    const body = { amount: '50000', method: 'CASH', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() };
    const send = () => h.http().post(`/orders/${o}/payments`).set(bearer(staff)).set('Idempotency-Key', key).send(body);
    const lost = new Error('Connection terminated unexpectedly');
    const answerLost = what === 'its answer cannot be kept';
    if (answerLost) vi.spyOn(h.app.get(Idempotency), 'complete').mockRejectedValueOnce(lost);
    else {
      const payments = h.app.get(PaymentRepository);
      const insert = payments.insert.bind(payments);
      const pool = h.app.get(Db).pool;
      const clients = new Map<number, pg.PoolClient & { processID: number }>();
      const onAcquire = (c: pg.PoolClient) => {
        const client = c as pg.PoolClient & { processID: number };
        clients.set(client.processID, client);
      };
      pool.on('acquire', onAcquire);
      vi.spyOn(payments, 'insert').mockImplementationOnce(async (t, p) => {
        pool.off('acquire', onAcquire);
        // The connection itself, which Db also uses for the COMMIT.
        const client = clients.get((await queryOne(t, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid)!;
        const query = client.query.bind(client) as (...args: unknown[]) => Promise<unknown>;
        // The server does the COMMIT, and the connection dies before its reply arrives. The client is not used again.
        Object.assign(client, {
          query: async (...args: unknown[]) => {
            const result = await query(...args);
            if (args[0] !== 'COMMIT') return result;
            await admin.query('SELECT pg_terminate_backend($1, 5000)', [client.processID]);
            throw lost;
          },
        });
        return insert(t, p);
      });
    }
    const first = await send();
    expect.soft(first.status).toBe(answerLost ? 201 : 500);
    const repeat = await send();
    expect.soft([repeat.status, repeat.body.code]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS']);
    expect((await admin.query('SELECT 1 FROM payment_transactions WHERE order_id = $1', [o])).rowCount).toBe(1);
  });

  it('PAY-10 the financial summary explains itself: counted and ignored transactions with reasons', async () => {
    const o = await order();
    const counted = await recordAndVerify(o, { amount: '200000' });
    await record(o, { amount: '50000', method: 'CASH' });
    const s = await summary(o);
    expect(s.countedTransactionIds).toEqual([counted.transaction.id]);
    expect(s.reasonCodes).toContain('PENDING_TXN_IGNORED');
    expect(s.finalCod).toBe('600000');
  });

  describe('D3: the recorder cannot reject (ADR-016 §3.2, 11.C)', () => {
    let reviewer: string; // staff + finance_reviewer: holds payments.verify
    let noVerify: string; // shop_admin: no payments.verify

    beforeAll(async () => {
      const fin = await admin.query<{ id: string }>("SELECT id FROM roles WHERE tenant_id = $1 AND code = 'finance_reviewer'", [world.a.id]);
      await admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [world.a.id, world.a.staff.membershipId, fin.rows[0]!.id]);
      reviewer = (await login(h, world.a.staff, world.a.slug)).accessToken;
      noVerify = (await login(h, world.a.admin, world.a.slug)).accessToken;
    });

    const reject = (id: string, token: string) => h.http().post(`/payments/${id}/reject`).set(bearer(token)).send({ reason: 'Không thấy trong sao kê' });
    const row = async (id: string) => (await admin.query<{ status: string; recorded_by: string }>('SELECT status, recorded_by FROM payment_transactions WHERE id = $1', [id])).rows[0]!;
    const events = async (id: string) => (await admin.query<{ to_status: string; actor_user_id: string }>('SELECT to_status, actor_user_id FROM payment_transaction_events WHERE transaction_id = $1 ORDER BY created_at, id', [id])).rows;
    const outboxRejected = async (id: string) => (await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'payment.rejected' AND payload->>'transactionId' = $2", [world.a.id, id])).rowCount;
    const auditRejected = async (id: string) => (await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'payment.rejected' AND entity_id = $2", [world.a.id, id])).rowCount;
    /** A payment recorded by the owner, still PENDING. */
    const ownersPayment = async (o: string, amount = '200000') => {
      const r = await record(o, { amount }, owner);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return (r.body as PaymentResult).transaction.id;
    };
    /** Runs `sql` in a transaction whose acting user (app.user_id) is `userId`, then rolls back; returns the error or null. */
    const asUser = async (userId: string, sql: string, params: unknown[]): Promise<{ code?: string; message?: string } | null> => {
      const c = await admin.connect();
      try {
        await c.query('BEGIN');
        await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [world.a.id, userId]);
        await c.query(sql, params);
        return null;
      } catch (err) {
        return err as { code?: string; message?: string };
      } finally {
        await c.query('ROLLBACK');
        c.release();
      }
    };

    it('SOD-R01 the recorder, holding payments.verify, is refused SEPARATION_OF_DUTIES; the payment stays PENDING; no event, audit or outbox', async () => {
      const o = await order();
      const id = await ownersPayment(o);
      const self = await reject(id, owner);
      expect([self.status, self.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      expect((await row(id)).status).toBe('PENDING');
      expect((await events(id)).map((e) => e.to_status)).toEqual(['PENDING']);
      expect(await outboxRejected(id)).toBe(0);
      expect(await auditRejected(id)).toBe(0);
      expect(await summary(o)).toMatchObject({ finalCod: '800000', paymentStatus: 'PAYMENT_REVIEW_REQUIRED' });
    });

    it('SOD-R02 another reviewer rejects: REJECTED, the event actor is that reviewer, the COD follows (PAY-07), one payment.rejected', async () => {
      const o = await order();
      const id = await ownersPayment(o);
      const r = await reject(id, reviewer);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((r.body as PaymentResult).transaction.status).toBe('REJECTED');
      expect((r.body as PaymentResult).financial).toMatchObject({ finalCod: '800000', paymentStatus: 'UNPAID' });
      expect((await events(id)).map((e) => [e.to_status, e.actor_user_id])).toEqual([
        ['PENDING', world.a.owner.id],
        ['REJECTED', world.a.staff.id],
      ]);
      expect(await outboxRejected(id)).toBe(1);
      expect(await auditRejected(id)).toBe(1);
    });

    it('SOD-R03 a user without payments.verify gets 403 FORBIDDEN, not SEPARATION_OF_DUTIES', async () => {
      const id = await ownersPayment(await order());
      const r = await reject(id, noVerify);
      expect([r.status, r.body.code]).toEqual([403, 'FORBIDDEN']);
      expect((await row(id)).status).toBe('PENDING');
    });

    it('SOD-R04 the same refusal on a DISPUTED transaction recorded by the caller; another reviewer may reject it', async () => {
      const id = await ownersPayment(await order());
      expect((await verify(id, reviewer)).status).toBe(200);
      // No dispute route exists yet: the fixture moves VERIFIED -> DISPUTED directly (an allowed transition, L-1).
      await admin.query("UPDATE payment_transactions SET status = 'DISPUTED' WHERE id = $1", [id]);
      const self = await reject(id, owner);
      expect([self.status, self.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      expect((await row(id)).status).toBe('DISPUTED');
      const other = await reject(id, reviewer);
      expect(other.status, JSON.stringify(other.body)).toBe(200);
      expect((await row(id)).status).toBe('REJECTED');
    });

    it('SOD-R05 rejecting twice is 409 PAYMENT_NOT_PENDING, for the rejecter and for the recorder; history unchanged', async () => {
      const id = await ownersPayment(await order());
      expect((await reject(id, reviewer)).status).toBe(200);
      const again = await reject(id, reviewer);
      expect([again.status, again.body.code]).toEqual([409, 'PAYMENT_NOT_PENDING']);
      const byRecorder = await reject(id, owner);
      expect([byRecorder.status, byRecorder.body.code]).toEqual([409, 'PAYMENT_NOT_PENDING']);
      expect((await events(id)).map((e) => e.to_status)).toEqual(['PENDING', 'REJECTED']);
      expect(await outboxRejected(id)).toBe(1);
    });

    it('SOD-R06 database backstop: a move to REJECTED by the recorder is refused outside the use case; no user, or another user, is not', async () => {
      const pending = await ownersPayment(await order());
      const toRejected = "UPDATE payment_transactions SET status = 'REJECTED' WHERE id = $1";
      const refused = await asUser(world.a.owner.id, toRejected, [pending]);
      expect(refused).toMatchObject({ code: '23000' });
      expect(refused?.message).toMatch(/^D3:/);
      expect(await asUser('', toRejected, [pending])).toBeNull(); // a system actor: app_current_user() is NULL
      expect(await asUser(world.a.staff.id, toRejected, [pending])).toBeNull();
      // Other moves by the recorder are not this rule's business (L-4 still guards verified_by).
      expect(await asUser(world.a.owner.id, "UPDATE payment_transactions SET status = 'FAILED' WHERE id = $1", [pending])).toBeNull();
      expect(await asUser(world.a.owner.id, "UPDATE payment_transactions SET status = 'VERIFIED', verified_by = $2, verified_at = now() WHERE id = $1", [pending, world.a.staff.id])).toBeNull();
      // From DISPUTED too.
      const disputed = await ownersPayment(await order());
      expect((await verify(disputed, reviewer)).status).toBe(200);
      await admin.query("UPDATE payment_transactions SET status = 'DISPUTED' WHERE id = $1", [disputed]);
      expect(await asUser(world.a.owner.id, toRejected, [disputed])).toMatchObject({ code: '23000', message: expect.stringMatching(/^D3:/) as unknown });
      expect(await asUser(world.a.staff.id, toRejected, [disputed])).toBeNull();
      // The L-1 checks of the same guard still fire.
      expect(await asUser(world.a.staff.id, 'UPDATE payment_transactions SET amount = 1 WHERE id = $1', [pending])).toMatchObject({ code: '23000', message: expect.stringMatching(/immutable/) as unknown });
      expect((await row(pending)).status).toBe('PENDING');
    });

    it('SOD-R07 a refund cannot be rejected or verified by its own recorder; another reviewer can reject it', async () => {
      const o = await order();
      const pay = await record(o, { amount: '800000', purpose: 'FULL' }, reviewer);
      const payId = (pay.body as PaymentResult).transaction.id;
      expect((await verify(payId, owner)).status).toBe(200);
      const refund = await h
        .http()
        .post(`/payments/${payId}/refunds`)
        .set(bearer(owner))
        .set('Idempotency-Key', randomUUID())
        .send({ method: 'BANK_TRANSFER', occurredAt: new Date().toISOString(), reason: 'Thiếu size', amount: '100000' });
      expect(refund.status, JSON.stringify(refund.body)).toBe(201);
      const refundId = (refund.body as PaymentResult).transaction.id;
      const selfReject = await reject(refundId, owner);
      expect([selfReject.status, selfReject.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      const selfVerify = await verify(refundId, owner);
      expect([selfVerify.status, selfVerify.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
      expect((await row(refundId)).status).toBe('PENDING');
      const other = await reject(refundId, reviewer);
      expect(other.status, JSON.stringify(other.body)).toBe(200);
      expect((await row(refundId)).status).toBe('REJECTED');
      expect((other.body as PaymentResult).financial).toMatchObject({ finalCod: '0', paymentStatus: 'FULLY_PAID' });
    });
  });
});
