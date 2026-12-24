import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Money } from '../../../shared/domain/money';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { OrderService } from '../../orders/application/order-service';
import { OrderRepository, type OrderRow } from '../../orders/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { PolicyReader, type EffectivePolicy } from '../../policies/application/policies';
import { parseGenericCsv, StatementFormatError, type StatementLine } from '../domain/bank-statement';
import { AMOUNT_TIME_WINDOW_MS, matchStatement, type LineMatch } from '../domain/statement-matching';
import { findOrderRef, orderRef, vietQrPayload } from '../domain/vietqr';
import { PaymentRepository, type PaymentRow } from './ports';
import { ReconciliationRepository, type ItemRow, type ItemStatus, type PayeeRow, type RunRow } from './reconciliation-ports';

export interface RunView {
  run: RunRow;
  items: ItemRow[];
}

/**
 * Bank-statement import (FR-REC-1). Every credit line becomes a reconciliation item; matching only
 * PROPOSES. Rules, in order:
 *  1. "LSC <orderRef>" in the description → that order: link its one open payment of the same
 *     amount, otherwise record a PENDING payment from the line (provider BANK_STATEMENT).
 *     Unknown, ambiguous or cancelled order → MISMATCH (review).
 *  2. No reference → exactly one open BANK_TRANSFER payment with the same amount within ±2 days.
 *     Several → UNMATCHED ("AMBIGUOUS"); none → UNMATCHED.
 * A line already imported (same bank reference, even from another file) is skipped (D-3).
 *
 * Policy `reconciliation` (owner-approved, 6.9) applies ONLY to rule 1 with an exact amount:
 *  - autoMatchExactReference → the payment is MATCHED at once (still PENDING: a person verifies);
 *  - autoVerifyExactMatch → also VERIFIED, attributed to the owner who approved that policy version.
 *    If that owner recorded the payment, separation of duties wins and it stays a proposal.
 */
@Injectable()
export class ImportBankStatement {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
    private readonly payments: PaymentRepository,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
    private readonly policies: PolicyReader,
  ) {}

  execute(auth: AuthContext, p: { format: 'GENERIC_CSV'; filename: string; content: string }): Promise<RunView> {
    let parsed: { lines: StatementLine[]; totalRows: number };
    try {
      parsed = parseGenericCsv(p.content);
    } catch (err) {
      if (err instanceof StatementFormatError) throw invalid('STATEMENT_FORMAT_INVALID', { line: err.lineNo, reason: err.message });
      throw err;
    }
    const sha = createHash('sha256').update(p.content).digest('hex');
    return this.tx.inTenant(auth, async (t) => {
      const runId = await this.recon.createRun(t, { tenantId: auth.tenantId, format: p.format, filename: p.filename, fileSha256: sha, lineCount: parsed.totalRows, uploadedBy: auth.userId });
      const policy = await this.policies.get(t, 'reconciliation');
      // R-10 (ONE-18, two imports): every lock is taken in one global order, so two imports of statements that name the same lines or
      // the same orders in a different order wait for each other instead of deadlocking. First the items, in line-key order (the
      // unique index on line_key makes a second import wait on a key the first one inserted); then the orders, by id (`match`),
      // before any payment row is touched (order before payment, the rank of every payment writer).
      const itemOf = await this.recon.insertItems(t, { tenantId: auth.tenantId, runId }, parsed.lines);
      const { matches, orders } = await this.match(t, parsed.lines.filter((l) => itemOf.has(l.lineNo)));
      const recorded = await this.recordPayments(t, auth, runId, matches, orders);
      const items = matches.map((m) => {
        const id = itemOf.get(m.line.lineNo)!;
        if (m.status !== 'PROPOSED') return { ...m, id, createdTransaction: false };
        return { ...m, id, transactionId: m.transactionId ?? recorded.get(m.line)!, createdTransaction: m.transactionId === null };
      });
      await this.recon.setMatches(t, items);
      const proposed = items.filter((i) => i.status === 'PROPOSED');
      let autoMatched = 0;
      let autoVerified = 0;
      if (policy.value.autoMatchExactReference) {
        for (const i of proposed.filter((p) => p.matchRule === 'ORDER_REF')) {
          const outcome = await this.applyPolicy(t, auth, { itemId: i.id, runId, line: i.line, transactionId: i.transactionId, orderId: i.orderId }, policy);
          if (outcome === 'VERIFIED') autoVerified++;
          else autoMatched++;
        }
      }
      await this.service.refreshAll(t, auth, [...new Set(proposed.map((i) => i.orderId))]);
      const duplicate = parsed.lines.length - items.length;
      await this.recon.setRunCounts(t, runId, { credit: parsed.lines.length, proposed: proposed.length, duplicate });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'reconciliation.statement_imported',
        entityType: 'reconciliation_run',
        entityId: runId,
        data: { format: p.format, fileSha256: sha, rows: parsed.totalRows, credits: parsed.lines.length, proposed: proposed.length, duplicate, autoMatched, autoVerified, policyVersion: policy.version },
      });
      const run = await this.recon.getRun(t, runId);
      if (!run) throw notFound();
      return { run, items: await this.recon.itemsForRun(t, runId) };
    });
  }

  /**
   * Matches the lines, and locks every order they name or are matched to: by id, and before any payment row is touched (R-08,
   * R-10). What was read before a lock may have changed while the import waited for it, so after new locks the payments are
   * read and the lines are matched again. Every payment writer locks the order first, so a match whose orders are all locked holds.
   */
  private async match(t: Tx, lines: StatementLine[]): Promise<{ matches: LineMatch[]; orders: Map<string, OrderRow> }> {
    const orderIds = await this.recon.ordersByRefs(t, [...new Set(lines.flatMap((l) => findOrderRef(l.description) ?? []))]);
    const named = [...orderIds.values()].flatMap((ids) => (ids.length === 1 ? ids : []));
    const unnamed = lines.filter((l) => !findOrderRef(l.description));
    const amounts = unnamed.map((l) => l.amount);
    const from = new Date(unnamed.reduce((at, l) => Math.min(at, l.occurredAt.getTime()), Infinity) - AMOUNT_TIME_WINDOW_MS);
    const to = new Date(unnamed.reduce((at, l) => Math.max(at, l.occurredAt.getTime()), -Infinity) + AMOUNT_TIME_WINDOW_MS);
    const orders = new Map<string, OrderRow>();
    for (;;) {
      const matches = matchStatement(lines, {
        orderIds,
        isCancelled: (orderId) => orders.get(orderId)?.status === 'CANCELLED',
        ofOrders: await this.recon.openPaymentsOfOrders(t, named),
        transfers: await this.recon.openPaymentsByAmount(t, amounts, from, to),
      });
      const toLock = [...new Set([...named, ...matches.flatMap((m) => m.orderId ?? [])])].filter((id) => !orders.has(id));
      if (toLock.length === 0) return { matches, orders };
      const locked = await this.orders.getOrders(t, toLock, true);
      if (locked.length < toLock.length) throw new Error('an order vanished during the import');
      for (const o of locked) orders.set(o.id, o);
    }
  }

  /** Records a PENDING payment for each line that names an order without an open payment of its amount; the payment ids by line. */
  private async recordPayments(t: Tx, auth: AuthContext, runId: string, matches: LineMatch[], orders: ReadonlyMap<string, OrderRow>): Promise<Map<StatementLine, string>> {
    const missing = matches.flatMap(({ line, status, orderId, transactionId }) =>
      status === 'PROPOSED' && transactionId === null ? [{ line, orderId, transactionId: randomUUID(), evidenceRef: `statement:${runId}#line-${line.lineNo}` }] : [],
    );
    await this.payments.insertMany(
      t,
      missing.map(({ line, orderId, transactionId, evidenceRef }) => ({
        id: transactionId,
        tenantId: auth.tenantId,
        orderId,
        customerId: orders.get(orderId)!.customerId,
        provider: 'BANK_STATEMENT',
        providerRef: line.lineKey,
        amount: line.amount,
        method: 'BANK_TRANSFER',
        type: 'PAYMENT',
        purpose: 'OTHER',
        occurredAt: line.occurredAt,
        originalTransactionId: null,
        evidenceRef,
        note: null,
        recordedBy: auth.userId,
      })),
    );
    await this.payments.addEvents(
      t,
      missing.map(({ transactionId, evidenceRef }) => ({
        tenantId: auth.tenantId,
        transactionId,
        fromStatus: null,
        toStatus: 'PENDING',
        fromReconciliation: null,
        toReconciliation: 'UNRECONCILED',
        actorUserId: auth.userId,
        reason: 'recorded from bank statement',
        evidenceRef,
      })),
    );
    // As RecordPayment: the worker re-checks the order's export version and its post-submission COD (COD-12, REC-07).
    await this.outbox.enqueueAll(t, auth.tenantId, 'payment.recorded', missing.map(({ transactionId, orderId }) => ({ transactionId, orderId })));
    return new Map(missing.map((m) => [m.line, m.transactionId]));
  }

  private async applyPolicy(
    t: Tx,
    auth: AuthContext,
    m: { itemId: string; runId: string; line: StatementLine; transactionId: string; orderId: string },
    policy: EffectivePolicy<'reconciliation'>,
  ): Promise<'MATCHED' | 'VERIFIED'> {
    const p = await this.payments.get(t, m.transactionId, true);
    if (!p || p.status !== 'PENDING' || !p.amount.equals(m.line.amount)) return 'MATCHED';
    const evidence = `statement:${m.runId}#line-${m.line.lineNo}${m.line.bankRef ? `:${m.line.bankRef}` : ''}`;
    const approver = policy.approvedBy;
    const verify = policy.value.autoVerifyExactMatch && approver !== null && approver !== p.recordedBy;
    const reason = `${verify ? 'auto-verified' : 'auto-matched'} under policy reconciliation v${policy.version ?? 0}`;
    await this.payments.setStatus(t, p.id, verify ? { status: 'VERIFIED', reconciliationStatus: 'MATCHED', verifiedBy: approver, evidenceRef: evidence } : { status: 'PENDING', reconciliationStatus: 'MATCHED', evidenceRef: evidence });
    await this.payments.addEvent(t, {
      tenantId: auth.tenantId,
      transactionId: p.id,
      fromStatus: 'PENDING',
      toStatus: verify ? 'VERIFIED' : 'PENDING',
      fromReconciliation: p.reconciliationStatus,
      toReconciliation: 'MATCHED',
      actorUserId: auth.userId,
      reason,
      evidenceRef: evidence,
    });
    if (!verify) return 'MATCHED';
    await this.recon.decide(t, m.itemId, { status: 'CONFIRMED', decidedBy: approver, note: 'AUTO_VERIFIED_BY_POLICY' });
    await this.audit.record(t, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'payment.verified',
      entityType: 'payment_transaction',
      entityId: p.id,
      data: { orderId: m.orderId, amount: p.amount.toString(), reconciliation: 'MATCHED', via: 'policy', policyVersion: policy.version, verifiedBy: approver, reconciliationItemId: m.itemId },
    });
    await this.outbox.enqueue(t, auth.tenantId, 'payment.verified', { transactionId: p.id, orderId: m.orderId });
    return 'VERIFIED';
  }
}

/**
 * A finance reviewer confirms a proposal: the payment becomes VERIFIED + MATCHED with the statement
 * line as evidence (separation of duties: never the person who recorded the payment).
 */
@Injectable()
export class ConfirmReconciliationItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
    private readonly payments: PaymentRepository,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, itemId: string): Promise<ItemRow> {
    return this.tx.inTenant(auth, async (t) => {
      const item = await this.recon.getItem(t, itemId, true);
      if (!item) throw notFound();
      if (item.status !== 'PROPOSED' || !item.transactionId || !item.orderId) throw conflict('ITEM_NOT_PROPOSED', { status: item.status });
      await this.orders.getOrder(t, item.orderId, true);
      const p = await this.payments.get(t, item.transactionId, true);
      if (!p) throw notFound();
      if (p.status !== 'PENDING') throw conflict('PAYMENT_NOT_PENDING', { status: p.status });
      if (!p.amount.equals(item.amount)) throw conflict('AMOUNT_MISMATCH');
      if (p.recordedBy === auth.userId) throw forbidden('SEPARATION_OF_DUTIES');
      const evidence = `statement:${item.runId}#line-${item.lineNo}${item.bankRef ? `:${item.bankRef}` : ''}`;
      await this.payments.setStatus(t, p.id, { status: 'VERIFIED', reconciliationStatus: 'MATCHED', verifiedBy: auth.userId, evidenceRef: evidence });
      await this.payments.addEvent(t, {
        tenantId: auth.tenantId,
        transactionId: p.id,
        fromStatus: p.status,
        toStatus: 'VERIFIED',
        fromReconciliation: p.reconciliationStatus,
        toReconciliation: 'MATCHED',
        actorUserId: auth.userId,
        reason: `statement match (${item.matchRule ?? 'manual'})`,
        evidenceRef: evidence,
      });
      await this.recon.decide(t, itemId, { status: 'CONFIRMED', decidedBy: auth.userId, note: null });
      const summary = await this.service.refresh(t, auth, item.orderId);
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'payment.verified',
        entityType: 'payment_transaction',
        entityId: p.id,
        data: { orderId: item.orderId, amount: p.amount.toString(), reconciliation: 'MATCHED', reconciliationItemId: itemId, matchRule: item.matchRule },
      });
      await this.outbox.enqueue(t, auth.tenantId, 'payment.verified', { transactionId: p.id, orderId: item.orderId, paymentStatus: summary.paymentStatus });
      const after = await this.recon.getItem(t, itemId);
      if (!after) throw notFound();
      return after;
    });
  }
}

@Injectable()
export class RejectReconciliationItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
    private readonly payments: PaymentRepository,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /**
   * Rejects a proposal. A payment the import itself recorded is rejected too; a staff-recorded one stays PENDING.
   * ADR-016 D3 / OPEN-9: the user whose import recorded that payment cannot reject the proposal, whatever the
   * payment's status (STEP_11C_PLAN.md D-2 (a)); a proposal over a staff-recorded payment never touches it.
   * Rejecting the payment needs `payments.verify` here too, checked first as the route of RejectPayment does (REC-09);
   * a rejection that leaves the payment alone needs the route's `reconciliation.manage` only.
   */
  execute(auth: AuthContext, itemId: string, reason: string): Promise<ItemRow> {
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const item = await this.recon.getItem(t, itemId, true);
      if (!item) throw notFound();
      if (item.status !== 'PROPOSED') throw conflict('ITEM_NOT_PROPOSED', { status: item.status });
      if (item.orderId) await this.orders.getOrder(t, item.orderId, true);
      let rejected: PaymentRow | undefined;
      if (item.createdTransaction && item.transactionId) {
        const p = await this.payments.get(t, item.transactionId, true);
        if (p?.status === 'PENDING' && !auth.permissions.has('payments.verify')) throw forbidden();
        if (p?.recordedBy === auth.userId) throw forbidden('SEPARATION_OF_DUTIES');
        if (p?.status === 'PENDING') {
          await this.payments.setStatus(t, p.id, { status: 'REJECTED', reconciliationStatus: p.reconciliationStatus });
          await this.payments.addEvent(t, {
            tenantId: auth.tenantId,
            transactionId: p.id,
            fromStatus: 'PENDING',
            toStatus: 'REJECTED',
            fromReconciliation: p.reconciliationStatus,
            toReconciliation: p.reconciliationStatus,
            actorUserId: auth.userId,
            reason: `statement match rejected: ${reason}`,
            evidenceRef: null,
          });
          rejected = p;
        }
      }
      await this.recon.decide(t, itemId, { status: 'REJECTED', decidedBy: auth.userId, note: reason.slice(0, 200) });
      const summary = item.orderId ? await this.service.refresh(t, auth, item.orderId) : undefined;
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'reconciliation.match_rejected', entityType: 'reconciliation_item', entityId: itemId, data: { reason, transactionId: item.transactionId } });
      // As RejectPayment, and only when a payment was rejected here: the worker re-checks the order (REC-08).
      if (rejected) await this.outbox.enqueue(t, auth.tenantId, 'payment.rejected', { transactionId: rejected.id, orderId: rejected.orderId, paymentStatus: summary?.paymentStatus });
      const after = await this.recon.getItem(t, itemId);
      if (!after) throw notFound();
      return after;
    });
  }
}

@Injectable()
export class GetReconciliationRun {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
  ) {}

  execute(auth: AuthContext, runId: string): Promise<RunView> {
    return this.tx.inTenant(auth, async (t) => {
      const run = await this.recon.getRun(t, runId);
      if (!run) throw notFound();
      return { run, items: await this.recon.itemsForRun(t, runId) };
    });
  }
}

@Injectable()
export class ListReconciliationItems {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
  ) {}

  execute(auth: AuthContext, p: { status?: ItemStatus; limit: number }): Promise<ItemRow[]> {
    return this.tx.inTenant(auth, (t) => this.recon.listItems(t, p));
  }
}

@Injectable()
export class CreatePayeeAccount {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, p: { bankBin: string; accountNumber: string; accountName: string; isDefault: boolean }): Promise<PayeeRow[]> {
    return this.tx.inTenant(auth, async (t) => {
      const first = (await this.recon.listPayees(t)).length === 0;
      const isDefault = p.isDefault || first;
      if (isDefault) await this.recon.clearDefaultPayee(t);
      const id = await this.recon.createPayee(t, { ...p, isDefault, tenantId: auth.tenantId, createdBy: auth.userId });
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'payments.payee_account_added', entityType: 'payee_account', entityId: id, data: { bankBin: p.bankBin, isDefault } });
      return this.recon.listPayees(t);
    });
  }
}

@Injectable()
export class ListPayeeAccounts {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly recon: ReconciliationRepository,
  ) {}

  execute(auth: AuthContext): Promise<PayeeRow[]> {
    return this.tx.inTenant(auth, (t) => this.recon.listPayees(t));
  }
}

export interface VietQrView {
  payload: string;
  amount: Money;
  orderRef: string;
  purpose: string;
  payee: Pick<PayeeRow, 'bankBin' | 'accountNumber' | 'accountName'>;
  /** integration_readiness level of VietQR: verify in banking apps before go-live. */
  readiness: 'DOCUMENTED';
}

/** VietQR for an order (FR-PAY-2). Default amount: the outstanding merchandise from the calculator. */
@Injectable()
export class GetOrderVietQr {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly recon: ReconciliationRepository,
  ) {}

  execute(auth: AuthContext, orderId: string, amount: Money | undefined): Promise<VietQrView> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.orders.getOrder(t, orderId);
      if (!o) throw notFound();
      if (o.status === 'CANCELLED') throw conflict('ORDER_CANCELLED');
      const s = this.service.summarize(o, await this.orders.itemsFor(t, [orderId]), await this.orders.ledgerFor(t, [orderId]), await this.service.financialPolicy(t));
      const value = amount ?? s.outstandingMerchandise;
      if (!value.isPositive()) throw conflict('NOTHING_TO_PAY');
      if (value.compare(s.outstandingMerchandise) > 0) throw invalid('AMOUNT_ABOVE_OUTSTANDING', { outstanding: s.outstandingMerchandise.toString() });
      const payee = await this.recon.defaultPayee(t);
      if (!payee) throw conflict('PAYEE_ACCOUNT_REQUIRED');
      const ref = orderRef(orderId);
      const purpose = `LSC ${ref}`;
      return {
        payload: vietQrPayload({ bankBin: payee.bankBin, accountNumber: payee.accountNumber, amount: value, purpose }),
        amount: value,
        orderRef: ref,
        purpose,
        payee: { bankBin: payee.bankBin, accountNumber: payee.accountNumber, accountName: payee.accountName },
        readiness: 'DOCUMENTED',
      };
    });
  }
}
