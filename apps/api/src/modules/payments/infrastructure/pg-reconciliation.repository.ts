import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ReconciliationRepository, type ItemMatch, type ItemRow, type ItemStatus, type PayeeRow, type RunRow } from '../application/reconciliation-ports';
import type { StatementLine } from '../domain/bank-statement';
import type { OpenPayment } from '../domain/statement-matching';

const runRow: z.ZodType<RunRow> = z.object({
  id: z.string(),
  source: z.enum(['BANK_STATEMENT', 'PROVIDER', 'CARRIER_REMITTANCE']),
  format: z.string(),
  filename: z.string(),
  fileSha256: z.string(),
  lineCount: z.number().int(),
  creditCount: z.number().int(),
  proposedCount: z.number().int(),
  duplicateCount: z.number().int(),
  uploadedBy: z.string(),
  createdAt: z.date(),
});
const itemRow = z
  .object({
    id: z.string(),
    runId: z.string(),
    lineNo: z.number().int(),
    lineKey: z.string(),
    bankRef: z.string().nullable(),
    amount: z.string(),
    occurredAt: z.date(),
    description: z.string(),
    status: z.enum(['UNMATCHED', 'PROPOSED', 'CONFIRMED', 'REJECTED', 'MISMATCH']),
    matchRule: z.enum(['ORDER_REF', 'AMOUNT_TIME']).nullable(),
    note: z.string().nullable(),
    orderId: z.string().nullable(),
    transactionId: z.string().nullable(),
    createdTransaction: z.boolean(),
    decidedBy: z.string().nullable(),
    decidedAt: z.date().nullable(),
  })
  .transform((r): ItemRow => ({ ...r, amount: Money.parse(r.amount) }));
const openRow = z
  .object({ id: z.string(), orderId: z.string(), amount: z.string(), at: z.number() })
  .transform((r): OpenPayment => ({ ...r, amount: Money.parse(r.amount) }));
const payeeRow: z.ZodType<PayeeRow> = z.object({
  id: z.string(),
  bankBin: z.string(),
  accountNumber: z.string(),
  accountName: z.string(),
  isDefault: z.boolean(),
  status: z.enum(['active', 'archived']),
});

const RUN_SELECT = `SELECT id, source, format, filename, file_sha256 AS "fileSha256", line_count AS "lineCount", credit_count AS "creditCount",
  proposed_count AS "proposedCount", duplicate_count AS "duplicateCount", uploaded_by AS "uploadedBy", created_at AS "createdAt" FROM reconciliation_runs`;
const ITEM_SELECT = `SELECT id, run_id AS "runId", line_no AS "lineNo", line_key AS "lineKey", bank_ref AS "bankRef", amount::text AS amount,
  occurred_at AS "occurredAt", description, status, match_rule AS "matchRule", note, order_id AS "orderId", transaction_id AS "transactionId",
  created_transaction AS "createdTransaction", decided_by AS "decidedBy", decided_at AS "decidedAt" FROM reconciliation_items`;
const PAYEE_SELECT = `SELECT id, bank_bin AS "bankBin", account_number AS "accountNumber", account_name AS "accountName", is_default AS "isDefault", status FROM payee_accounts`;
/**
 * A payment is open for matching when it is pending, unreconciled and not claimed by a live statement line (at most one has it,
 * reconciliation_items_tx_uq). The subquery looks that line up in the index for each payment. As NOT EXISTS it became a join, and
 * with outdated statistics PostgreSQL compared every payment with every live line.
 */
const OPEN_SELECT = `SELECT p.id, p.order_id AS "orderId", p.amount::text AS amount, (extract(epoch FROM p.occurred_at) * 1000)::float8 AS at
  FROM payment_transactions p WHERE p.type = 'PAYMENT' AND p.status = 'PENDING' AND p.reconciliation_status = 'UNRECONCILED'
  AND (SELECT ri.id FROM reconciliation_items ri WHERE ri.transaction_id = p.id AND ri.status IN ('PROPOSED', 'CONFIRMED')) IS NULL`;
const idRow = z.object({ id: z.string() });

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

@Injectable()
export class PgReconciliationRepository extends ReconciliationRepository {
  async createRun(tx: Tx, p: { tenantId: string; format: string; filename: string; fileSha256: string; lineCount: number; uploadedBy: string }): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        idRow,
        `INSERT INTO reconciliation_runs (tenant_id, source, format, filename, file_sha256, line_count, credit_count, proposed_count, duplicate_count, uploaded_by)
         VALUES ($1, 'BANK_STATEMENT', $2, $3, $4, $5, 0, 0, 0, $6) RETURNING id`,
        [p.tenantId, p.format, p.filename, p.fileSha256, p.lineCount, p.uploadedBy],
      );
      if (!r) throw new Error('run insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('STATEMENT_ALREADY_IMPORTED');
      throw err;
    }
  }

  async setRunCounts(tx: Tx, runId: string, c: { credit: number; proposed: number; duplicate: number }): Promise<void> {
    await execute(tx, 'UPDATE reconciliation_runs SET credit_count = $2, proposed_count = $3, duplicate_count = $4 WHERE id = $1', [runId, c.credit, c.proposed, c.duplicate]);
  }

  getRun(tx: Tx, id: string): Promise<RunRow | undefined> {
    return queryOne(tx, runRow, `${RUN_SELECT} WHERE id = $1`, [id]);
  }

  async insertItems(tx: Tx, run: { tenantId: string; runId: string }, lines: readonly StatementLine[]): Promise<Map<number, string>> {
    if (lines.length === 0) return new Map();
    const rows = await queryMany(
      tx,
      z.object({ id: z.string(), lineNo: z.number().int() }),
      `INSERT INTO reconciliation_items (tenant_id, run_id, line_no, line_key, bank_ref, amount, occurred_at, description, status)
       SELECT $1, $2, l.no, l.key, l.bank_ref, l.amount, l.occurred_at, l.description, 'UNMATCHED'
         FROM unnest($3::int[], $4::text[], $5::text[], $6::numeric[], $7::timestamptz[], $8::text[]) AS l(no, key, bank_ref, amount, occurred_at, description)
        ORDER BY l.key COLLATE "C", l.no
       ON CONFLICT (tenant_id, line_key) DO NOTHING RETURNING id, line_no AS "lineNo"`,
      [
        run.tenantId,
        run.runId,
        lines.map((l) => l.lineNo),
        lines.map((l) => l.lineKey),
        lines.map((l) => l.bankRef),
        lines.map((l) => l.amount.toString()),
        lines.map((l) => l.occurredAt),
        lines.map((l) => l.description),
      ],
    );
    return new Map(rows.map((r) => [r.lineNo, r.id]));
  }

  async setMatches(tx: Tx, items: readonly ItemMatch[]): Promise<void> {
    if (items.length === 0) return;
    await execute(
      tx,
      `UPDATE reconciliation_items i SET status = m.status, match_rule = m.match_rule, note = m.note, order_id = m.order_id,
              transaction_id = m.transaction_id, created_transaction = m.created_transaction
         FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::uuid[], $6::uuid[], $7::boolean[])
           AS m(id, status, match_rule, note, order_id, transaction_id, created_transaction)
        WHERE i.id = m.id`,
      [
        items.map((i) => i.id),
        items.map((i) => i.status),
        items.map((i) => i.matchRule),
        items.map((i) => i.note),
        items.map((i) => i.orderId),
        items.map((i) => i.transactionId),
        items.map((i) => i.createdTransaction),
      ],
    );
  }

  async decide(tx: Tx, id: string, p: { status: 'CONFIRMED' | 'REJECTED'; decidedBy: string; note: string | null }): Promise<void> {
    await execute(tx, 'UPDATE reconciliation_items SET status = $2, decided_by = $3, decided_at = now(), note = coalesce($4, note) WHERE id = $1', [id, p.status, p.decidedBy, p.note]);
  }

  getItem(tx: Tx, id: string, lock = false): Promise<ItemRow | undefined> {
    return queryOne(tx, itemRow, `${ITEM_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  itemsForRun(tx: Tx, runId: string): Promise<ItemRow[]> {
    return queryMany(tx, itemRow, `${ITEM_SELECT} WHERE run_id = $1 ORDER BY line_no`, [runId]);
  }

  listItems(tx: Tx, p: { status?: ItemStatus; limit: number }): Promise<ItemRow[]> {
    return queryMany(tx, itemRow, `${ITEM_SELECT} WHERE ($1::text IS NULL OR status = $1) ORDER BY occurred_at, id LIMIT $2`, [p.status ?? null, p.limit]);
  }

  async ordersByRefs(tx: Tx, refs: readonly string[]): Promise<Map<string, string[]>> {
    if (refs.length === 0) return new Map();
    // The bounds are uuid parameters: under RLS a condition on the text of the id, or a bound that SQL casts to uuid, cannot use
    // the index and reads every order of the shop for every reference.
    const rows = await queryMany(
      tx,
      z.object({ ref: z.string(), id: z.string() }),
      `SELECT r.ref, o.id FROM unnest($1::text[], $2::uuid[], $3::uuid[]) AS r(ref, low, high)
        CROSS JOIN LATERAL (SELECT id FROM orders WHERE id BETWEEN r.low AND r.high ORDER BY id LIMIT 2) o`,
      [refs, refs.map((r) => r.padEnd(32, '0')), refs.map((r) => r.padEnd(32, 'f'))],
    );
    return new Map([...Map.groupBy(rows, (r) => r.ref)].map(([ref, found]) => [ref, found.map((r) => r.id)]));
  }

  async openPaymentsOfOrders(tx: Tx, orderIds: readonly string[]): Promise<OpenPayment[]> {
    if (orderIds.length === 0) return [];
    return queryMany(tx, openRow, `${OPEN_SELECT} AND p.order_id = ANY($1::uuid[]) ORDER BY p.occurred_at, p.id`, [orderIds]);
  }

  async openPaymentsByAmount(tx: Tx, amounts: readonly Money[], from: Date, to: Date): Promise<OpenPayment[]> {
    if (amounts.length === 0) return [];
    return queryMany(
      tx,
      openRow,
      `${OPEN_SELECT} AND p.amount = ANY($1::numeric[]) AND p.method = 'BANK_TRANSFER' AND p.occurred_at BETWEEN $2 AND $3 ORDER BY p.occurred_at, p.id`,
      [[...new Set(amounts.map((a) => a.toString()))], from, to],
    );
  }

  async createPayee(tx: Tx, p: { tenantId: string; bankBin: string; accountNumber: string; accountName: string; isDefault: boolean; createdBy: string }): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        idRow,
        'INSERT INTO payee_accounts (tenant_id, bank_bin, account_number, account_name, is_default, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [p.tenantId, p.bankBin, p.accountNumber, p.accountName, p.isDefault, p.createdBy],
      );
      if (!r) throw new Error('payee insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('PAYEE_ACCOUNT_EXISTS');
      throw err;
    }
  }

  async clearDefaultPayee(tx: Tx): Promise<void> {
    await execute(tx, 'UPDATE payee_accounts SET is_default = false WHERE is_default');
  }

  listPayees(tx: Tx): Promise<PayeeRow[]> {
    return queryMany(tx, payeeRow, `${PAYEE_SELECT} ORDER BY is_default DESC, created_at, id`);
  }

  defaultPayee(tx: Tx): Promise<PayeeRow | undefined> {
    return queryOne(tx, payeeRow, `${PAYEE_SELECT} WHERE is_default AND status = 'active'`);
  }
}
