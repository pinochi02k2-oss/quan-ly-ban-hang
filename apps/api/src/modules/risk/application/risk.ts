import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { invalid, notFound } from '../../../shared/application/errors';
import { containsContactData } from '../../../shared/domain/contact-data';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository } from '../../customers/application/ports';
import { PolicyReader } from '../../policies/application/policies';
import { assess, eventForShipmentStatus, windowStart, type Assessment, type RiskEvent, type RiskKind } from '../domain/assessment';

export abstract class RiskRepository {
  /** False when the (kind, source) event already exists: every source yields an event once. */
  abstract insert(
    tx: Tx,
    e: {
      tenantId: string;
      customerId: string;
      orderId: string | null;
      kind: RiskKind;
      sourceType: 'SHIPMENT' | 'MANUAL';
      sourceRef: string;
      reason: string | null;
      occurredAt: Date;
      recordedBy: string | null;
    },
  ): Promise<string | undefined>;
  abstract eventsSince(tx: Tx, customerId: string, from: Date): Promise<RiskEvent[]>;
  /** Confirmed orders of the customer created since `from` (the history the score rests on). */
  abstract ordersObserved(tx: Tx, customerId: string, from: Date): Promise<number>;
  /**
   * The shipment's order and customer, and the event that moved it to `status` (latest applied). Undefined when the parcel says nothing
   * about the buyer: a secondary one, or one that moved although its cancellation was recorded.
   */
  abstract shipmentOutcome(
    tx: Tx,
    shipmentId: string,
    status: string,
  ): Promise<{ orderId: string; customerId: string; carrierStatus: string | null; occurredAt: Date | null } | undefined>;
  abstract orderCustomer(tx: Tx, orderId: string): Promise<string | undefined>;
}

export interface RiskView extends Assessment {
  customerId: string;
  policyVersion: number | null;
  /** Always a person: the assessment suggests, it never acts (directive §7). */
  decidedBy: 'HUMAN';
}

async function record(tx: Tx, repo: RiskRepository, audit: AuditLog, e: Parameters<RiskRepository['insert']>[1]): Promise<string | undefined> {
  const id = await repo.insert(tx, e);
  if (!id) return undefined;
  await audit.record(tx, {
    tenantId: e.tenantId,
    actorUserId: e.recordedBy,
    action: 'customer.risk_event_recorded',
    entityType: 'customer',
    entityId: e.customerId,
    data: { riskEventId: id, kind: e.kind, sourceType: e.sourceType, sourceRef: e.sourceRef, orderId: e.orderId, ...(e.recordedBy ? {} : { actor: 'system:risk' }) },
  });
  return id;
}

/**
 * `shipment.status_changed` consumer: a failed delivery (with the carrier's status as its reason), a return,
 * or a delivery (COD paid on delivery) becomes one event per shipment and kind. Idempotent.
 */
@Injectable()
export class RecordShipmentOutcome {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: RiskRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(tenantId: string, p: { shipmentId: string; to: string }): Promise<{ recorded: boolean }> {
    const kind = eventForShipmentStatus(p.to);
    if (!kind) return Promise.resolve({ recorded: false });
    return this.tx.inTenant({ tenantId }, async (t) => {
      const s = await this.repo.shipmentOutcome(t, p.shipmentId, p.to);
      if (!s) return { recorded: false };
      const id = await record(t, this.repo, this.audit, {
        tenantId,
        customerId: s.customerId,
        orderId: s.orderId,
        kind,
        sourceType: 'SHIPMENT',
        sourceRef: `shipment:${p.shipmentId}`,
        reason: kind === 'PAID_ON_TIME' ? null : s.carrierStatus,
        occurredAt: s.occurredAt ?? new Date(),
        recordedBy: null,
      });
      return { recorded: id !== undefined };
    });
  }
}

/** Staff record what a carrier cannot know: the customer could not be reached to confirm the order. */
@Injectable()
export class RecordUnreachable {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: RiskRepository,
    private readonly customers: CustomerRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, customerId: string, p: { orderId: string | null; reason: string }): Promise<{ id: string }> {
    if (containsContactData(p.reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      await holdCustomer(this.customers, t, customerId);
      if (p.orderId && (await this.repo.orderCustomer(t, p.orderId)) !== customerId) throw invalid('ORDER_NOT_OF_CUSTOMER', { orderId: p.orderId });
      const id = await record(t, this.repo, this.audit, {
        tenantId: auth.tenantId,
        customerId,
        orderId: p.orderId,
        kind: 'UNREACHABLE_CONFIRMATION',
        sourceType: 'MANUAL',
        sourceRef: `manual:${randomUUID()}`,
        reason: p.reason,
        occurredAt: new Date(),
        recordedBy: auth.userId,
      });
      if (!id) throw new Error('manual risk event was not recorded');
      return { id };
    });
  }
}

/**
 * The customer's risk with its explanation: level, score, every contributing event and its weight, why the
 * level was capped, and what a person may do. Reading it changes nothing (no label, no block).
 */
@Injectable()
export class GetCustomerRisk {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: RiskRepository,
    private readonly customers: CustomerRepository,
    private readonly policies: PolicyReader,
  ) {}

  execute(auth: AuthContext, customerId: string, now = new Date()): Promise<RiskView> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.customers.getCustomer(t, customerId))) throw notFound();
      const policy = await this.policies.get(t, 'risk');
      const from = windowStart(now, policy.value.windowDays);
      const a = assess(await this.repo.eventsSince(t, customerId, from), await this.repo.ordersObserved(t, customerId, from), policy.value, now);
      return { customerId, ...a, policyVersion: policy.version, decidedBy: 'HUMAN' };
    });
  }
}
