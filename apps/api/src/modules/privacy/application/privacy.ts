import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { invalid, notFound } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { readBefore, readChange, type StoredContent } from '../../order-changes/application/content';
import { Outbox } from '../../outbox/application/outbox.port';
import { PolicyReader } from '../../policies/application/policies';

export type RetentionCategory = 'LIVE_COMMENT_TEXT' | 'WEBHOOK_PAYLOAD' | 'MESSAGE_BODY' | 'IDEMPOTENCY_KEY';

export interface CustomerExportRows {
  customer: { id: string; displayName: string; phoneEnc: string | null; note: string | null; status: string; erasedAt: Date | null; createdAt: Date };
  identities: { platform: string; platformUserId: string; displayName: string | null; createdAt: Date }[];
  addresses: {
    id: string;
    recipientName: string;
    phoneEnc: string;
    lineEnc: string;
    provinceCode: string;
    districtCode: string | null;
    wardCode: string;
    status: string;
    isDefault: boolean;
  }[];
  consents: { purpose: string; channel: string; action: string; noticeVersion: string; recordedAt: Date }[];
  orders: {
    id: string;
    status: string;
    createdAt: Date;
    shipAddressEnc: string | null;
    finalCod: string | null;
    paymentStatus: string | null;
    items: { sku: string; quantity: number; unitPrice: string; status: string }[];
    /** The changes that were asked for once a carrier had the order. */
    changeRequests: ({ kind: string; status: string; requestedAt: Date } & StoredContent)[];
  }[];
  payments: { orderId: string; amount: string; method: string; status: string; occurredAt: Date }[];
  /**
   * Every comment of the buyer, ordered or not, with the texts of its edits. `authorKnownByNameOnly`: imported without an
   * author id and matched by name without accents or capitals, so another person may have written it; staff check it first.
   */
  comments: {
    rawText: string;
    authorName: string;
    authorKnownByNameOnly: boolean;
    receivedAt: Date;
    redactedAt: Date | null;
    edits: { previousText: string; newText: string; editedAt: Date }[];
  }[];
  messages: { bodyEnc: string; purpose: string; status: string; createdAt: Date; redactedAt: Date | null }[];
  riskEvents: { kind: string; reason: string | null; occurredAt: Date }[];
}

/** What an erasure is about to change, locked. */
export interface ErasureRows {
  addressIds: string[];
  /** The orders that have a ship-to. */
  shipTos: { orderId: string; provinceCode: string; wardCode: string }[];
  webhookEventIds: string[];
  commentIds: string[];
}

export abstract class PrivacyRepository {
  abstract exportRows(tx: Tx, customerId: string): Promise<CustomerExportRows | undefined>;
  /** Locks the customer: waits for every transaction that is storing something for them, and keeps the next ones waiting. */
  abstract lockCustomer(tx: Tx, customerId: string): Promise<{ erased: boolean } | undefined>;
  /** Orders not cancelled whose shipment has not reached a final status (or that never shipped), and orders with an open change request. */
  abstract openOrders(tx: Tx, customerId: string): Promise<number>;
  /** Locks every row an erasure changes without waiting: throws the conflict CUSTOMER_BUSY when somebody else holds one. */
  abstract lockForErasure(tx: Tx, customerId: string): Promise<ErasureRows>;
  abstract erase(
    tx: Tx,
    p: {
      customerId: string;
      addresses: { id: string; phoneEnc: string; phoneHmac: string; lineEnc: string }[];
      orders: { orderId: string; shipAddressEnc: string }[];
      webhookEventIds: string[];
      commentIds: string[];
      /** What replaces the person and the street in a stored answer (the parts of `shipTo` that name the buyer). */
      shipToMark: Record<string, string>;
      messageBodyEnc: string;
    },
  ): Promise<Record<string, number>>;
  abstract redactCommentsBefore(tx: Tx, cutoff: Date): Promise<number>;
  abstract redactWebhooksBefore(tx: Tx, cutoff: Date): Promise<number>;
  abstract redactMessagesBefore(tx: Tx, cutoff: Date, bodyEnc: string): Promise<number>;
  /** Deletes the shop's idempotency keys that have expired on the database clock, which is the cutoff returned. Leaves those somebody else holds. */
  abstract deleteExpiredKeys(tx: Tx): Promise<{ cutoff: Date; affected: number }>;
  abstract recordRetention(tx: Tx, r: { tenantId: string; category: RetentionCategory; cutoff: Date; affected: number; policyVersion: number | null }): Promise<void>;
  abstract recordDsr(
    tx: Tx,
    r: {
      tenantId: string;
      customerId: string;
      kind: 'EXPORT' | 'ERASE';
      status: 'COMPLETED' | 'REFUSED';
      refusalReason: string | null;
      summary: Record<string, number>;
      requestedBy: string;
    },
  ): Promise<string>;
}

const months = (now: Date, n: number) => {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - n);
  return d;
};
const SHIP_TO_MARK = { recipientName: '[đã xoá]', phone: '0000000000', line: '[đã xoá]' };
const REDACTED_BODY = '[Nội dung đã xoá theo hạn lưu hoặc yêu cầu của khách]';

/**
 * Retention (SECURITY_AND_PRIVACY §5), meant to run daily per shop (not scheduled yet, ADR-022): comments with their
 * edits and reviews, and raw webhook payloads past their period, and message bodies past theirs, are redacted once;
 * expired idempotency keys are deleted; every run is logged per category. Financial records and the audit log are out
 * of scope for jobs.
 */
@Injectable()
export class RunRetention {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: PrivacyRepository,
    private readonly pii: PiiCipher,
    private readonly policies: PolicyReader,
    private readonly audit: AuditLog,
  ) {}

  execute(actor: { tenantId: string }, now = new Date()): Promise<Record<RetentionCategory, number>> {
    return this.tx.inTenant(actor, async (t) => {
      const policy = await this.policies.get(t, 'retention');
      const runs: [RetentionCategory, Date, () => Promise<number>][] = [
        // The events before the comments, as the processing of an event locks them (LO-3, ADR-023 §2).
        ['WEBHOOK_PAYLOAD', months(now, policy.value.webhookPayloadMonths), () => this.repo.redactWebhooksBefore(t, months(now, policy.value.webhookPayloadMonths))],
        ['LIVE_COMMENT_TEXT', months(now, policy.value.liveCommentMonths), () => this.repo.redactCommentsBefore(t, months(now, policy.value.liveCommentMonths))],
        [
          'MESSAGE_BODY',
          months(now, policy.value.messageMonths),
          () => this.repo.redactMessagesBefore(t, months(now, policy.value.messageMonths), this.pii.seal(actor.tenantId, 'message.body', REDACTED_BODY)),
        ],
      ];
      const out = {} as Record<RetentionCategory, number>;
      for (const [category, cutoff, run] of runs) {
        const affected = await run();
        out[category] = affected;
        await this.repo.recordRetention(t, { tenantId: actor.tenantId, category, cutoff, affected, policyVersion: policy.version });
      }
      const keys = await this.repo.deleteExpiredKeys(t); // 24 h after the call, not a policy period
      out.IDEMPOTENCY_KEY = keys.affected;
      await this.repo.recordRetention(t, { tenantId: actor.tenantId, category: 'IDEMPOTENCY_KEY', ...keys, policyVersion: null });
      await this.audit.record(t, {
        tenantId: actor.tenantId,
        actorUserId: null,
        action: 'privacy.retention_run',
        entityType: 'tenant',
        entityId: actor.tenantId,
        data: { ...out, actor: 'system:retention' },
      });
      return out;
    });
  }
}

/** DSR export: one customer's record, orders, payments, comments and messages, decrypted, as one JSON package. Audited. */
@Injectable()
export class ExportCustomerData {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: PrivacyRepository,
    private readonly pii: PiiCipher,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, customerId: string): Promise<Record<string, unknown>> {
    return this.tx.inTenant(auth, async (t) => {
      const r = await this.repo.exportRows(t, customerId);
      if (!r) throw notFound();
      const open = (field: Parameters<PiiCipher['open']>[1], v: string | null) => (v ? this.pii.open(auth.tenantId, field, v) : null);
      const pkg = {
        format: 'lsc-dsr-export-v1',
        generatedAt: new Date().toISOString(),
        customer: { ...r.customer, phone: open('customer.phone', r.customer.phoneEnc), phoneEnc: undefined },
        identities: r.identities,
        addresses: r.addresses.map((a) => ({
          id: a.id,
          recipientName: a.recipientName,
          phone: open('address.phone', a.phoneEnc),
          line: open('address.line', a.lineEnc),
          provinceCode: a.provinceCode,
          districtCode: a.districtCode,
          wardCode: a.wardCode,
          status: a.status,
          isDefault: a.isDefault,
        })),
        consents: r.consents,
        orders: r.orders.map((o) => ({
          id: o.id,
          status: o.status,
          createdAt: o.createdAt,
          shipTo: o.shipAddressEnc ? (JSON.parse(open('order.ship_address', o.shipAddressEnc)!) as unknown) : null,
          finalCod: o.finalCod,
          paymentStatus: o.paymentStatus,
          items: o.items,
          changeRequests: o.changeRequests.map((q) => {
            const asked = { kind: q.kind, status: q.status, requestedAt: q.requestedAt };
            if (q.kind !== 'CHANGE') return asked; // a cancellation holds nothing about the buyer
            // The notes stay out, as they do for the order itself, and so does the reason: staff wrote them.
            const { notes: _held, ...before } = readBefore(this.pii, auth.tenantId, q).content;
            const { notes: _asked, ...change } = readChange(this.pii, auth.tenantId, q);
            return { ...asked, parts: [...q.parts, ...q.undoParts], before, change };
          }),
        })),
        payments: r.payments,
        comments: r.comments,
        messages: r.messages.map((m) => ({ text: open('message.body', m.bodyEnc), purpose: m.purpose, status: m.status, createdAt: m.createdAt, redactedAt: m.redactedAt })),
        riskEvents: r.riskEvents,
      };
      const summary = {
        identities: r.identities.length,
        addresses: r.addresses.length,
        consents: r.consents.length,
        orders: r.orders.length,
        changeRequests: r.orders.reduce((n, o) => n + o.changeRequests.length, 0),
        payments: r.payments.length,
        comments: r.comments.length,
        commentEdits: r.comments.reduce((n, c) => n + c.edits.length, 0),
        messages: r.messages.length,
        riskEvents: r.riskEvents.length,
      };
      const id = await this.repo.recordDsr(t, { tenantId: auth.tenantId, customerId, kind: 'EXPORT', status: 'COMPLETED', refusalReason: null, summary, requestedBy: auth.userId });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'privacy.dsr_exported',
        entityType: 'customer',
        entityId: customerId,
        data: { dsrId: id, ...summary },
      });
      return { dsrId: id, ...pkg };
    });
  }
}

/**
 * DSR erase: pseudonymises one customer (SECURITY_AND_PRIVACY §5). Refused while an order is still open — a
 * parcel on its way and an undecided change request need its address; staff finish or cancel them first. Personal data is replaced by markers
 * once and for all; orders, payments, approvals, consent records and the audit log stay with their ids.
 *
 * Locks (STEP_ERASURE_RACE_PLAN §2.1): the customer comes first and is the one row this waits for. Whoever was storing
 * something for them has committed by then, and nobody starts before the end. Every other row is either free or ends the
 * request with 409 CUSTOMER_BUSY, so the erasure and another flow never wait for each other.
 */
@Injectable()
export class EraseCustomer {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: PrivacyRepository,
    private readonly pii: PiiCipher,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(
    auth: AuthContext,
    customerId: string,
    p: { confirm: boolean },
  ): Promise<{ dsrId: string; status: 'COMPLETED' | 'REFUSED'; refusalReason: string | null; summary: Record<string, number> }> {
    if (!p.confirm) throw invalid('CONFIRMATION_REQUIRED');
    return this.tx.inTenant(auth, async (t) => {
      const customer = await this.repo.lockCustomer(t, customerId);
      if (!customer) throw notFound();
      const refuse = async (reason: 'OPEN_ORDERS' | 'ALREADY_ERASED', summary: Record<string, number>) => {
        const dsrId = await this.repo.recordDsr(t, {
          tenantId: auth.tenantId,
          customerId,
          kind: 'ERASE',
          status: 'REFUSED',
          refusalReason: reason,
          summary,
          requestedBy: auth.userId,
        });
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'privacy.dsr_erase_refused',
          entityType: 'customer',
          entityId: customerId,
          data: { dsrId, reason, ...summary },
        });
        return { dsrId, status: 'REFUSED' as const, refusalReason: reason, summary };
      };
      if (customer.erased) return refuse('ALREADY_ERASED', {});
      const open = await this.repo.openOrders(t, customerId);
      if (open > 0) return refuse('OPEN_ORDERS', { openOrders: open });
      const rows = await this.repo.lockForErasure(t, customerId);
      const tenantId = auth.tenantId;
      const addresses = rows.addressIds.map((id) => ({
        id,
        phoneEnc: this.pii.seal(tenantId, 'address.phone', '0000000000'),
        phoneHmac: this.pii.lookupHash(tenantId, 'phone', `erased:${id}:${randomUUID()}`),
        lineEnc: this.pii.seal(tenantId, 'address.line', '[đã xoá]'),
      }));
      const orders = rows.shipTos.map((o) => ({
        orderId: o.orderId,
        // Province and ward stay (statistics, carrier reports); the person and the street do not.
        shipAddressEnc: this.pii.seal(
          tenantId,
          'order.ship_address',
          JSON.stringify({ ...SHIP_TO_MARK, provinceCode: o.provinceCode, districtCode: null, wardCode: o.wardCode }),
        ),
      }));
      const summary = await this.repo.erase(t, {
        customerId,
        addresses,
        orders,
        webhookEventIds: rows.webhookEventIds,
        commentIds: rows.commentIds,
        shipToMark: SHIP_TO_MARK,
        messageBodyEnc: this.pii.seal(tenantId, 'message.body', REDACTED_BODY),
      });
      // An export version that still waits and lists one of these orders no longer matches it. The event has it made again (ORD-02);
      // without it the version could be neither approved nor rejected.
      for (const o of orders) await this.outbox.enqueue(t, tenantId, 'order.changed', { orderId: o.orderId });
      const dsrId = await this.repo.recordDsr(t, { tenantId, customerId, kind: 'ERASE', status: 'COMPLETED', refusalReason: null, summary, requestedBy: auth.userId });
      await this.audit.record(t, {
        tenantId,
        actorUserId: auth.userId,
        action: 'privacy.customer_erased',
        entityType: 'customer',
        entityId: customerId,
        data: { dsrId, ...summary },
      });
      return { dsrId, status: 'COMPLETED' as const, refusalReason: null, summary };
    });
  }
}
