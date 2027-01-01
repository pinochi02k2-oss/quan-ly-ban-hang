import { Injectable } from '@nestjs/common';
import type { Money } from '../../../shared/domain/money';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { RefundRule } from '../../order-changes/application/refund-rule';
import { Outbox } from '../../outbox/application/outbox.port';
import { OrderService, type FinancialView } from '../../orders/application/order-service';
import { OrderRepository } from '../../orders/application/ports';
import { isCounted } from '../domain/order-financial-calculator';
import type { FinancialSummary } from './order-financials';
import { PaymentRepository, type PaymentEventRow, type PaymentMethod, type PaymentRow, type TransactionPurpose } from './ports';

export type PaymentView = PaymentRow & { events: Omit<PaymentEventRow, 'transactionId'>[] };
export interface PaymentResult {
  transaction: PaymentView;
  /** The order's money after this change, from OrderFinancialCalculator. */
  financial: FinancialView;
}

interface Deps {
  payments: PaymentRepository;
  service: OrderService;
  audit: AuditLog;
  outbox: Outbox;
}

async function paymentView(tx: Tx, payments: PaymentRepository, id: string): Promise<PaymentView> {
  const p = await payments.get(tx, id);
  if (!p) throw notFound();
  const events = (await payments.eventsFor(tx, [id])).map(({ transactionId: _t, ...e }) => e);
  return { ...p, events };
}

/** Audit + outbox + summary projection in the same transaction as the ledger change (L-1). */
async function finish(tx: Tx, auth: AuthContext, d: Deps, p: { transactionId: string; orderId: string; action: string; topic: string; data: Record<string, unknown> }): Promise<PaymentResult> {
  const summary = await d.service.refresh(tx, auth, p.orderId);
  await d.audit.record(tx, { tenantId: auth.tenantId, actorUserId: auth.userId, action: p.action, entityType: 'payment_transaction', entityId: p.transactionId, data: { orderId: p.orderId, ...p.data } });
  // No PII and no amounts beyond what reconciliation needs in the outbox payload.
  await d.outbox.enqueue(tx, auth.tenantId, p.topic, { transactionId: p.transactionId, orderId: p.orderId, paymentStatus: summary.paymentStatus });
  return { transaction: await paymentView(tx, d.payments, p.transactionId), financial: d.service.financialView(summary) };
}

export interface RecordPaymentInput {
  amount: Money;
  method: PaymentMethod;
  purpose: TransactionPurpose;
  provider: string;
  providerRef: string | null;
  occurredAt: Date;
  evidenceRef: string | null;
  note: string | null;
}

/** Staff report a payment. It is PENDING and UNRECONCILED, so it changes nothing until verified (Rule D). */
@Injectable()
export class RecordPayment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, orderId: string, p: RecordPaymentInput): Promise<PaymentResult> {
    return this.tx.inTenant(auth, async (t) => {
      const order = await this.orders.getOrder(t, orderId, true);
      if (!order) throw notFound();
      if (order.status === 'CANCELLED') throw conflict('ORDER_CANCELLED');
      const id = await this.payments.insert(t, {
        ...p,
        tenantId: auth.tenantId,
        orderId,
        customerId: order.customerId,
        type: 'PAYMENT',
        originalTransactionId: null,
        recordedBy: auth.userId,
      });
      await this.payments.addEvent(t, {
        tenantId: auth.tenantId,
        transactionId: id,
        fromStatus: null,
        toStatus: 'PENDING',
        fromReconciliation: null,
        toReconciliation: 'UNRECONCILED',
        actorUserId: auth.userId,
        reason: 'recorded',
        evidenceRef: p.evidenceRef,
      });
      return finish(t, auth, { payments: this.payments, service: this.service, audit: this.audit, outbox: this.outbox }, {
        transactionId: id,
        orderId,
        action: 'payment.recorded',
        topic: 'payment.recorded',
        data: { amount: p.amount.toString(), method: p.method, purpose: p.purpose, provider: p.provider, hasProviderRef: p.providerRef !== null },
      });
    });
  }
}

/**
 * A finance reviewer confirms a pending (or disputed) transaction with evidence: VERIFIED + MANUALLY_CONFIRMED.
 * MATCHED is reserved for bank-statement reconciliation (step 6.8). Separation of duties (L-4): never the recorder.
 */
@Injectable()
export class VerifyPayment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly service: OrderService,
    private readonly refunds: RefundRule,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, id: string, p: { evidenceRef: string; note: string | null }): Promise<PaymentResult> {
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.payments.get(t, id);
      if (!before) throw notFound();
      await this.orders.getOrder(t, before.orderId, true); // serialize with order edits (lock order first)
      const current = await this.payments.get(t, id, true);
      if (!current) throw notFound();
      if (current.status !== 'PENDING' && current.status !== 'DISPUTED') throw conflict('PAYMENT_NOT_PENDING', { status: current.status });
      if (current.recordedBy === auth.userId) throw forbidden('SEPARATION_OF_DUTIES');
      if (current.type !== 'PAYMENT') await this.refunds.assertAllowed(t, current.orderId);
      await this.payments.setStatus(t, id, { status: 'VERIFIED', reconciliationStatus: 'MANUALLY_CONFIRMED', verifiedBy: auth.userId, evidenceRef: p.evidenceRef });
      await this.payments.addEvent(t, {
        tenantId: auth.tenantId,
        transactionId: id,
        fromStatus: current.status,
        toStatus: 'VERIFIED',
        fromReconciliation: current.reconciliationStatus,
        toReconciliation: 'MANUALLY_CONFIRMED',
        actorUserId: auth.userId,
        reason: p.note,
        evidenceRef: p.evidenceRef,
      });
      return finish(t, auth, { payments: this.payments, service: this.service, audit: this.audit, outbox: this.outbox }, { transactionId: id, orderId: current.orderId, action: 'payment.verified', topic: 'payment.verified', data: { type: current.type, amount: current.amount.toString() } });
    });
  }
}

/** A finance reviewer rejects a pending (or disputed) transaction. Separation of duties (ADR-016 D3): never the recorder. */
@Injectable()
export class RejectPayment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, id: string, reason: string): Promise<PaymentResult> {
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.payments.get(t, id);
      if (!before) throw notFound();
      await this.orders.getOrder(t, before.orderId, true);
      const current = await this.payments.get(t, id, true);
      if (!current) throw notFound();
      if (current.status !== 'PENDING' && current.status !== 'DISPUTED') throw conflict('PAYMENT_NOT_PENDING', { status: current.status });
      // ADR-016 D3: the recorder never rejects their own transaction (payments, refunds and reversals alike); 0056 is the backstop.
      if (current.recordedBy === auth.userId) throw forbidden('SEPARATION_OF_DUTIES');
      await this.payments.setStatus(t, id, { status: 'REJECTED', reconciliationStatus: current.reconciliationStatus });
      await this.payments.addEvent(t, {
        tenantId: auth.tenantId,
        transactionId: id,
        fromStatus: current.status,
        toStatus: 'REJECTED',
        fromReconciliation: current.reconciliationStatus,
        toReconciliation: current.reconciliationStatus,
        actorUserId: auth.userId,
        reason,
        evidenceRef: null,
      });
      return finish(t, auth, { payments: this.payments, service: this.service, audit: this.audit, outbox: this.outbox }, { transactionId: id, orderId: current.orderId, action: 'payment.rejected', topic: 'payment.rejected', data: { reason } });
    });
  }
}

/**
 * L-7: a refund or reversal is a new PENDING row linked to a counted payment; it never exceeds what is
 * left of that payment, and it counts only after its own verification (SoD applies again). Neither is possible while the cancellation of
 * an order is open whose parcel can still reach the buyer (`RefundRule`); rejecting stays possible.
 */
@Injectable()
export class RecordRefund {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
    private readonly service: OrderService,
    private readonly refunds: RefundRule,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(
    auth: AuthContext,
    originalId: string,
    p: { type: 'REFUND' | 'REVERSAL'; amount: Money; method: PaymentMethod; provider: string; providerRef: string | null; occurredAt: Date; reason: string; evidenceRef: string | null },
  ): Promise<PaymentResult> {
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.payments.get(t, originalId);
      if (!before) throw notFound();
      await this.orders.getOrder(t, before.orderId, true);
      const original = await this.payments.get(t, originalId, true);
      if (!original) throw notFound();
      if (original.type !== 'PAYMENT' || !isCounted(original)) throw conflict('PAYMENT_NOT_COUNTED', { status: original.status, reconciliationStatus: original.reconciliationStatus });
      await this.refunds.assertAllowed(t, original.orderId);
      const remaining = original.amount.subtract(await this.payments.undoneAmount(t, originalId));
      if (p.amount.compare(remaining) > 0) throw conflict('REFUND_EXCEEDS_PAYMENT', { remaining: remaining.toString() });
      const id = await this.payments.insert(t, {
        tenantId: auth.tenantId,
        orderId: original.orderId,
        customerId: original.customerId,
        provider: p.provider,
        providerRef: p.providerRef,
        amount: p.amount,
        method: p.method,
        type: p.type,
        purpose: 'OTHER',
        occurredAt: p.occurredAt,
        originalTransactionId: originalId,
        evidenceRef: p.evidenceRef,
        note: p.reason,
        recordedBy: auth.userId,
      });
      await this.payments.addEvent(t, {
        tenantId: auth.tenantId,
        transactionId: id,
        fromStatus: null,
        toStatus: 'PENDING',
        fromReconciliation: null,
        toReconciliation: 'UNRECONCILED',
        actorUserId: auth.userId,
        reason: p.reason,
        evidenceRef: p.evidenceRef,
      });
      return finish(t, auth, { payments: this.payments, service: this.service, audit: this.audit, outbox: this.outbox }, {
        transactionId: id,
        orderId: original.orderId,
        action: 'payment.refund_recorded',
        topic: 'payment.refund_recorded',
        data: { originalTransactionId: originalId, type: p.type, amount: p.amount.toString() },
      });
    });
  }
}

@Injectable()
export class ListOrderPayments {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly payments: PaymentRepository,
  ) {}

  execute(auth: AuthContext, orderId: string): Promise<PaymentView[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.orders.getOrder(t, orderId))) throw notFound();
      const rows = await this.payments.listForOrder(t, orderId);
      const events = await this.payments.eventsFor(t, rows.map((r) => r.id));
      return rows.map((r) => ({ ...r, events: events.filter((e) => e.transactionId === r.id).map(({ transactionId: _t, ...e }) => e) }));
    });
  }
}

/** The full calculator output with reason codes, counted and ignored transactions (API: financial-summary). */
@Injectable()
export class GetFinancialSummary {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
  ) {}

  execute(auth: AuthContext, orderId: string): Promise<FinancialSummary> {
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.orders.getOrder(t, orderId);
      if (!o) throw notFound();
      return this.service.summarize(o, await this.orders.itemsFor(t, [orderId]), await this.orders.ledgerFor(t, [orderId]), await this.service.financialPolicy(t));
    });
  }
}
