import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { PaymentRepository, type NewPaymentEventRow, type NewPaymentRow, type PaymentEventRow, type PaymentRow, type ReconciliationStatus, type TransactionStatus } from '../application/ports';

const txStatus = z.enum(['PENDING', 'VERIFIED', 'FAILED', 'REJECTED', 'DISPUTED']);
const recon = z.enum(['UNRECONCILED', 'MATCHED', 'MISMATCH', 'MANUALLY_CONFIRMED']);

const paymentRow = z
  .object({
    id: z.string(),
    orderId: z.string(),
    customerId: z.string(),
    provider: z.string(),
    providerRef: z.string().nullable(),
    amount: z.string(),
    method: z.enum(['BANK_TRANSFER', 'EWALLET', 'CASH', 'PLATFORM', 'CARRIER_COD_REMITTANCE', 'OTHER']),
    type: z.enum(['PAYMENT', 'REFUND', 'REVERSAL', 'CHARGEBACK', 'TRANSFER_IN', 'TRANSFER_OUT']),
    purpose: z.enum(['DEPOSIT', 'BALANCE', 'FULL', 'OTHER']),
    status: txStatus,
    reconciliationStatus: recon,
    occurredAt: z.date(),
    originalTransactionId: z.string().nullable(),
    evidenceRef: z.string().nullable(),
    note: z.string().nullable(),
    recordedBy: z.string(),
    verifiedBy: z.string().nullable(),
    verifiedAt: z.date().nullable(),
    createdAt: z.date(),
  })
  .transform((r): PaymentRow => ({ ...r, amount: Money.parse(r.amount) }));

const eventRow: z.ZodType<PaymentEventRow> = z.object({
  id: z.string(),
  transactionId: z.string(),
  fromStatus: txStatus.nullable(),
  toStatus: txStatus,
  fromReconciliation: recon.nullable(),
  toReconciliation: recon,
  actorUserId: z.string(),
  reason: z.string().nullable(),
  evidenceRef: z.string().nullable(),
  createdAt: z.date(),
});

const SELECT = `SELECT id, order_id AS "orderId", customer_id AS "customerId", provider, provider_transaction_ref AS "providerRef",
  amount::text AS amount, method, type, purpose, status, reconciliation_status AS "reconciliationStatus", occurred_at AS "occurredAt",
  original_transaction_id AS "originalTransactionId", evidence_ref AS "evidenceRef", note, recorded_by AS "recordedBy",
  verified_by AS "verifiedBy", verified_at AS "verifiedAt", created_at AS "createdAt" FROM payment_transactions`;

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

@Injectable()
export class PgPaymentRepository extends PaymentRepository {
  async insert(tx: Tx, p: NewPaymentRow): Promise<string> {
    const id = randomUUID();
    await this.insertMany(tx, [{ ...p, id }]);
    return id;
  }

  async insertMany(tx: Tx, payments: readonly (NewPaymentRow & { id: string })[]): Promise<void> {
    if (payments.length === 0) return;
    try {
      await execute(
        tx,
        `INSERT INTO payment_transactions (id, tenant_id, order_id, customer_id, provider, provider_transaction_ref, amount, method, type, purpose,
                                           occurred_at, original_transaction_id, evidence_ref, note, recorded_by)
         SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[], $6::text[], $7::numeric[], $8::text[], $9::text[], $10::text[],
                              $11::timestamptz[], $12::uuid[], $13::text[], $14::text[], $15::uuid[])`,
        [
          payments.map((p) => p.id),
          payments.map((p) => p.tenantId),
          payments.map((p) => p.orderId),
          payments.map((p) => p.customerId),
          payments.map((p) => p.provider),
          payments.map((p) => p.providerRef),
          payments.map((p) => p.amount.toString()),
          payments.map((p) => p.method),
          payments.map((p) => p.type),
          payments.map((p) => p.purpose),
          payments.map((p) => p.occurredAt),
          payments.map((p) => p.originalTransactionId),
          payments.map((p) => p.evidenceRef),
          payments.map((p) => p.note),
          payments.map((p) => p.recordedBy),
        ],
      );
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('DUPLICATE_PROVIDER_REF', { provider: payments[0]!.provider });
      if (pgCode(err) === '23514' && payments.some((p) => p.originalTransactionId)) throw conflict('REFUND_EXCEEDS_PAYMENT');
      throw err;
    }
  }

  get(tx: Tx, id: string, lock = false): Promise<PaymentRow | undefined> {
    return queryOne(tx, paymentRow, `${SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  listForOrder(tx: Tx, orderId: string): Promise<PaymentRow[]> {
    return queryMany(tx, paymentRow, `${SELECT} WHERE order_id = $1 ORDER BY occurred_at, id`, [orderId]);
  }

  async eventsFor(tx: Tx, transactionIds: string[]): Promise<PaymentEventRow[]> {
    if (transactionIds.length === 0) return [];
    return queryMany(
      tx,
      eventRow,
      `SELECT id, transaction_id AS "transactionId", from_status AS "fromStatus", to_status AS "toStatus",
              from_reconciliation AS "fromReconciliation", to_reconciliation AS "toReconciliation", actor_user_id AS "actorUserId",
              reason, evidence_ref AS "evidenceRef", created_at AS "createdAt"
         FROM payment_transaction_events WHERE transaction_id = ANY($1) ORDER BY created_at, id`,
      [transactionIds],
    );
  }

  async setStatus(tx: Tx, id: string, p: { status: TransactionStatus; reconciliationStatus: ReconciliationStatus; verifiedBy?: string; evidenceRef?: string }): Promise<void> {
    await execute(
      tx,
      `UPDATE payment_transactions SET status = $2, reconciliation_status = $3,
              verified_by = coalesce($4, verified_by), verified_at = CASE WHEN $4::uuid IS NOT NULL THEN now() ELSE verified_at END,
              evidence_ref = coalesce($5, evidence_ref), updated_at = now()
        WHERE id = $1`,
      [id, p.status, p.reconciliationStatus, p.verifiedBy ?? null, p.evidenceRef ?? null],
    );
  }

  addEvent(tx: Tx, e: NewPaymentEventRow): Promise<void> {
    return this.addEvents(tx, [e]);
  }

  async addEvents(tx: Tx, events: readonly NewPaymentEventRow[]): Promise<void> {
    if (events.length === 0) return;
    await execute(
      tx,
      `INSERT INTO payment_transaction_events (tenant_id, transaction_id, from_status, to_status, from_reconciliation, to_reconciliation, actor_user_id, reason, evidence_ref)
       SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::uuid[], $8::text[], $9::text[])`,
      [
        events.map((e) => e.tenantId),
        events.map((e) => e.transactionId),
        events.map((e) => e.fromStatus),
        events.map((e) => e.toStatus),
        events.map((e) => e.fromReconciliation),
        events.map((e) => e.toReconciliation),
        events.map((e) => e.actorUserId),
        events.map((e) => e.reason),
        events.map((e) => e.evidenceRef),
      ],
    );
  }

  async undoneAmount(tx: Tx, originalId: string): Promise<Money> {
    const r = await queryOne(
      tx,
      z.object({ s: z.string() }),
      "SELECT coalesce(sum(amount), 0)::text AS s FROM payment_transactions WHERE original_transaction_id = $1 AND status NOT IN ('REJECTED', 'FAILED')",
      [originalId],
    );
    return Money.parse(r?.s ?? '0');
  }
}
