import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, notFound, invalid } from '../../../shared/application/errors';
import { containsContactData } from '../../../shared/domain/contact-data';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { Outbox } from '../../outbox/application/outbox.port';
import { classifyEvent, TERMINAL, type EventOutcome, type ShipmentStatus } from '../domain/tracking';
import { codExceptionDue, codProblem, isMoneyException, PAYMENT_REVIEWS } from '../domain/cod-exception';
import { CodExceptionRepository, type CodHolding } from './cod-exception-ports';
import { CarrierAdapters, CarrierResultRepository, ShippingAccountRepository, type RawTrackingEvent } from './ports';
import { ShipmentRepository, type ShipmentEventRow, type ShipmentExceptionRow, type ShipmentRow } from './shipment-ports';

interface Actor {
  tenantId: string;
  userId: string | null;
}

/** `carrier.item_succeeded` consumer: every successful submission becomes a shipment (CREATED). Idempotent. */
@Injectable()
export class CreateShipment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly results: CarrierResultRepository,
    private readonly shipments: ShipmentRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(actor: Actor, resultId: string): Promise<ShipmentRow | undefined> {
    return this.tx.inTenant(actor, async (t) => {
      const r = await this.results.get(t, resultId);
      if (!r || r.status !== 'SUCCEEDED' || !r.waybill || r.codAccepted === null) return undefined;
      const existing = await this.shipments.forResult(t, r.id);
      if (existing) return existing;
      const id = await this.shipments.insert(t, {
        tenantId: actor.tenantId,
        resultId: r.id,
        versionId: r.versionId,
        exportItemId: r.exportItemId,
        orderId: r.orderId,
        shippingAccountId: r.shippingAccountId,
        carrierCode: r.carrierCode,
        waybill: r.waybill,
        codAmount: r.codAccepted,
        isSimulated: r.isSimulated,
      });
      const s = id ? await this.shipments.get(t, id) : await this.shipments.forResult(t, r.id);
      if (!s) return undefined;
      if (id) {
        await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipment.created', entityType: 'shipment', entityId: id, data: { waybill: r.waybill, carrier: r.carrierCode, codAmount: r.codAccepted } });
        if (r.exceptionCode === 'CARRIER_COD_MISMATCH')
          await this.shipments.openException(t, { tenantId: actor.tenantId, shipmentId: id, kind: 'CARRIER_COD_MISMATCH', detail: { codSent: r.codSent, codAccepted: r.codAccepted }, dedupeKey: 'COD_MISMATCH' });
      }
      return s;
    });
  }
}

export interface IngestSummary {
  received: number;
  duplicates: number;
  outcomes: Record<EventOutcome, number>;
  status: ShipmentStatus;
}

/**
 * Applies tracking events to a shipment (FR-TRK-1/2, AUTOMATION_WORKFLOWS §4): each carrier event is stored
 * once (dedupe by carrier event id), events are applied in time order, the status moves only along an
 * allowed edge, older events are kept as history, and anything that does not fit opens an exception.
 *
 * An end that a person recorded stands until the carrier reports (ADR-016 11.E-B4): the same end confirms it, and a parcel that was
 * cancelled and picked up after all takes that state and opens an exception.
 */
@Injectable()
export class IngestTrackingEvents {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly shipments: ShipmentRepository,
    private readonly adapters: CarrierAdapters,
    private readonly accounts: ShippingAccountRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(actor: Actor, shipmentId: string, source: ShipmentEventRow['source'], raw: RawTrackingEvent[]): Promise<IngestSummary> {
    return this.tx.inTenant(actor, async (t) => {
      await this.shipments.holdOrder(t, shipmentId);
      const s = await this.shipments.get(t, shipmentId, true);
      if (!s) throw notFound();
      const account = s.shippingAccountId ? await this.accounts.get(t, s.shippingAccountId) : undefined;
      const adapter = account ? this.adapters.for(account) : undefined;
      if (!adapter) throw conflict('CARRIER_ADAPTER_UNAVAILABLE');
      const outcomes: Record<EventOutcome, number> = { APPLIED: 0, NO_CHANGE: 0, OUT_OF_ORDER: 0, INVALID_TRANSITION: 0, UNKNOWN_STATUS: 0 };
      let current = s.status;
      let lastAt = s.lastEventAt;
      let endRecordedAt = s.endUnconfirmedSince;
      let duplicates = 0;
      for (const e of [...raw].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime())) {
        const normalized = await this.shipments.mapStatus(t, adapter.statusProfile, e.rawStatus);
        const outcome = classifyEvent(current, lastAt, normalized, e.occurredAt, endRecordedAt);
        const stored = await this.shipments.insertEvent(t, { tenantId: actor.tenantId, shipmentId: s.id, source, carrierEventId: e.carrierEventId, carrierStatusRaw: e.rawStatus, normalizedStatus: normalized, occurredAt: e.occurredAt, outcome });
        if (!stored) {
          duplicates++;
          continue;
        }
        outcomes[outcome]++;
        if (outcome === 'APPLIED' && normalized) {
          await this.shipments.setStatus(t, s.id, normalized, e.occurredAt);
          await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipment.status_changed', entityType: 'shipment', entityId: s.id, data: { from: current, to: normalized, occurredAt: e.occurredAt.toISOString(), source } });
          await this.outbox.enqueue(t, actor.tenantId, 'shipment.status_changed', { shipmentId: s.id, orderId: s.orderId, from: current, to: normalized });
          // ADR-016 K-7: a secondary parcel still moves as evidence; every status move of it opens an exception for a person. So does a
          // parcel that was picked up although a person recorded its cancellation (11.E-B4).
          const alarm = s.secondary ? ({ kind: 'SECONDARY_SHIPMENT_MOVED', key: 'SECONDARY' } as const) : endRecordedAt ? ({ kind: 'MOVED_AFTER_CANCELLATION', key: 'MOVED' } as const) : null;
          if (alarm && (await this.shipments.openException(t, { tenantId: actor.tenantId, shipmentId: s.id, kind: alarm.kind, detail: { from: current, to: normalized, raw: e.rawStatus, occurredAt: e.occurredAt.toISOString() }, dedupeKey: `${alarm.key}:${current}->${normalized}` })))
            await this.outbox.enqueue(t, actor.tenantId, 'shipment.exception_opened', { shipmentId: s.id, kind: alarm.kind });
          current = normalized;
          lastAt = e.occurredAt;
          endRecordedAt = null;
        } else if (outcome === 'NO_CHANGE') {
          await this.shipments.touch(t, s.id, e.occurredAt);
          if (!lastAt || e.occurredAt > lastAt) lastAt = e.occurredAt;
          if (endRecordedAt) await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipment.end_confirmed', entityType: 'shipment', entityId: s.id, data: { status: current, occurredAt: e.occurredAt.toISOString(), source } });
          endRecordedAt = null;
        } else if (outcome === 'INVALID_TRANSITION') {
          await this.shipments.openException(t, { tenantId: actor.tenantId, shipmentId: s.id, kind: 'INVALID_TRANSITION', detail: { from: current, to: normalized, raw: e.rawStatus, occurredAt: e.occurredAt.toISOString() }, dedupeKey: `INVALID:${current}->${normalized}` });
        } else if (outcome === 'UNKNOWN_STATUS') {
          await this.shipments.openException(t, { tenantId: actor.tenantId, shipmentId: s.id, kind: 'UNKNOWN_CARRIER_STATUS', detail: { raw: e.rawStatus, profile: adapter.statusProfile, occurredAt: e.occurredAt.toISOString() }, dedupeKey: `UNKNOWN:${e.rawStatus}` });
        }
      }
      return { received: raw.length, duplicates, outcomes, status: current };
    });
  }
}

/** Polls the carrier for one shipment's tracking (FR-TRK-1: webhook or polling) and ingests what it reports. */
@Injectable()
export class RefreshShipment {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly shipments: ShipmentRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly ingest: IngestTrackingEvents,
  ) {}

  async execute(actor: Actor, shipmentId: string): Promise<IngestSummary> {
    const { shipment, account } = await this.tx.inTenant(actor, async (t) => {
      const s = await this.shipments.get(t, shipmentId);
      if (!s) throw notFound();
      return { shipment: s, account: s.shippingAccountId ? await this.accounts.get(t, s.shippingAccountId) : undefined };
    });
    const adapter = account ? this.adapters.for(account) : undefined;
    if (!account || !adapter) throw conflict('CARRIER_ADAPTER_UNAVAILABLE');
    const r = await adapter.trackingEvents({ tenantId: actor.tenantId, account }, shipment.waybill);
    if (r.kind === 'UNAVAILABLE') throw conflict('CARRIER_TRACKING_UNAVAILABLE');
    return this.ingest.execute(actor, shipment.id, 'POLL', r.events);
  }
}

/** Polls every shipment of the shop that the carrier may still report about (the scheduled tracking job; AUTOMATION_WORKFLOWS §4). */
@Injectable()
export class PollActiveShipments {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly shipments: ShipmentRepository,
    private readonly refresh: RefreshShipment,
  ) {}

  async execute(actor: Actor, limit = 200): Promise<{ polled: number; failed: number }> {
    const active = await this.tx.inTenant(actor, (t) => this.shipments.active(t, limit));
    let failed = 0;
    for (const s of active) {
      try {
        await this.refresh.execute(actor, s.id);
      } catch {
        failed++;
      }
    }
    return { polled: active.length, failed };
  }
}

/**
 * ORDER_APPROVAL §6, ADR-016 §3.2 N-2 and OD-4: an order that is at a carrier and then changes its money (a payment verified, a refund) is not
 * approved again, a person has to settle it with the carrier. Opens POST_SUBMISSION_FINANCIAL_CHANGE when the live final COD differs from
 * what the carrier collects, and again when it changes after such an exception was closed (`codExceptionDue`).
 *
 * One is open for a parcel at a time. One that was opened on the carrier row before there was a parcel is that of the parcel, and while it is
 * open the live COD in it is brought up to date. Nothing here closes one.
 *
 * The order is locked `FOR SHARE`: a closing and a change of the money wait, two checks do not.
 */
@Injectable()
export class CheckPostSubmissionChange {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly cod: CodExceptionRepository,
    private readonly gate: SubmissionGate,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** `byEvent`: an event of the order or of its payments led here, so a payment that needs review is recorded (ONE-63). */
  execute(actor: Actor, orderId: string, byEvent = false): Promise<{ opened: number }> {
    return this.tx.inTenant(actor, async (t) => {
      await this.gate.lockOrderShared(t, orderId);
      const holdings = await this.cod.holdings(t, orderId);
      if (holdings.length === 0) return { opened: 0 };
      const money = await this.gate.liveMoney(t, actor, orderId);
      if (!money) return { opened: 0 };
      const live = money.finalCod;
      const cases = await this.cod.cases(t, orderId);
      // The audit log is one lock for the whole shop, so everything else comes first (Round 27).
      const renamed: { id: string; from: string | null }[] = [];
      const opened: { holding: CodHolding; detail: Record<string, unknown> }[] = [];
      for (const holding of holdings) {
        const { place, resultId, shipmentId, sent, accepted } = holding;
        const own = cases.filter((c) => c.resultId === resultId || (shipmentId !== null && c.shipmentId === shipmentId));
        const open = own.filter((c) => c.closing === null);
        const change = open.find((c) => c.kind === 'POST_SUBMISSION_FINANCIAL_CHANGE');
        if (change) {
          if (await this.cod.rename(t, change, live)) renamed.push({ id: change.id, from: change.named });
          continue;
        }
        // The carrier accepted another COD than was sent, and the order has not changed: that is open already.
        if (place === 'PARCEL' && live === sent && open.length > 0) continue;
        const last = own.find((c) => c.closing !== null);
        if (!codExceptionDue(place, { live, sent, accepted }, last?.closing ?? null)) continue;
        const detail =
          place === 'ROW'
            ? { carrierCodSent: sent, carrierCodAccepted: accepted, liveFinalCod: live, resultStatus: holding.resultStatus }
            : { carrierCod: accepted, liveFinalCod: live, shipmentStatus: holding.shipmentStatus };
        if (await this.cod.open(t, { tenantId: actor.tenantId, holding, orderId, detail, dedupeKey: `COD:after:${last?.id ?? 'none'}` })) opened.push({ holding, detail });
      }

      const record = (action: string, entityType: string, entityId: string, data: Record<string, unknown>) => this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action, entityType, entityId, data });
      for (const r of renamed) await record('shipping.cod_exception_updated', 'cod_exception', r.id, { orderId, from: r.from, to: live });
      for (const { holding, detail } of opened) {
        const kind = 'POST_SUBMISSION_FINANCIAL_CHANGE';
        if (holding.shipmentId === null) {
          await record('carrier.post_submission_change', 'carrier_result', holding.resultId, detail);
          await this.outbox.enqueue(t, actor.tenantId, 'carrier.exception_opened', { resultId: holding.resultId, orderId, kind });
        } else {
          await record('shipment.post_submission_change', 'shipment', holding.shipmentId, detail);
          await this.outbox.enqueue(t, actor.tenantId, 'shipment.exception_opened', { shipmentId: holding.shipmentId, kind });
        }
      }
      // ONE-63: the COD is right as far as anybody knows, and still nobody may take the payment for settled.
      if (byEvent && PAYMENT_REVIEWS.includes(money.paymentStatus) && !holdings.some((x) => codProblem(x.place, { live, sent: x.sent, accepted: x.accepted })))
        await record('order.payment_review_after_sending', 'order', orderId, { paymentStatus: money.paymentStatus, liveFinalCod: live });
      return { opened: opened.length };
    });
  }
}

/**
 * The check of many orders, each in its own transaction: after a policy activation every order with a live carrier row (CNF-20), and once a day
 * the orders whose COD is still at a carrier (F-5, `shipping.cod_sweep`), for an event that was lost.
 */
@Injectable()
export class CheckPostSubmissionChangeForTenant {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly shipments: ShipmentRepository,
    private readonly cod: CodExceptionRepository,
    private readonly check: CheckPostSubmissionChange,
  ) {}

  /** In pages by order id. One failing order does not stop the others; the first error is thrown at the end. */
  async execute(actor: Actor, which: 'ALL' | 'SWEEP' = 'ALL'): Promise<{ orders: number; opened: number }> {
    let after: string | null = null;
    let orders = 0;
    let opened = 0;
    let failure: unknown;
    for (;;) {
      const page: string[] = await this.tx.inTenant(actor, (t) => (which === 'SWEEP' ? this.cod.ordersToSweep(t, after, 200) : this.shipments.ordersWithLiveRows(t, after, 200)));
      for (const id of page) {
        try {
          opened += (await this.check.execute(actor, id)).opened;
        } catch (e) {
          failure ??= e;
        }
      }
      orders += page.length;
      if (page.length < 200) break;
      after = page[page.length - 1]!;
    }
    if (failure !== undefined) throw failure instanceof Error ? failure : new Error('a post-submission check failed', { cause: failure });
    return { orders, opened };
  }
}

export interface ShipmentView extends ShipmentRow {
  events: ShipmentEventRow[];
  exceptions: ShipmentExceptionRow[];
}

@Injectable()
export class ReadShipments {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly shipments: ShipmentRepository,
  ) {}

  list(auth: AuthContext, statuses: ShipmentStatus[] | null): Promise<ShipmentRow[]> {
    return this.tx.inTenant(auth, (t) => this.shipments.list(t, { statuses, limit: 200 }));
  }

  one(auth: AuthContext, id: string): Promise<ShipmentView> {
    return this.tx.inTenant(auth, async (t) => {
      const s = await this.shipments.get(t, id);
      if (!s) throw notFound();
      return { ...s, events: await this.shipments.events(t, id), exceptions: await this.shipments.exceptions(t, { shipmentId: id, limit: 100 }) };
    });
  }

  exceptions(auth: AuthContext, status: 'OPEN' | 'RESOLVED' | undefined): Promise<ShipmentExceptionRow[]> {
    return this.tx.inTenant(auth, (t) => this.shipments.exceptions(t, { status, limit: 200 }));
  }
}

@Injectable()
export class ResolveShipmentException {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly shipments: ShipmentRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string, resolution: string): Promise<ShipmentExceptionRow> {
    if (containsContactData(resolution)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const x = await this.shipments.getException(t, id, true);
      if (!x) throw notFound();
      if (x.status !== 'OPEN') throw conflict('EXCEPTION_ALREADY_RESOLVED');
      // OD-4: an exception about money is closed with a file (`CloseCodException`).
      if (isMoneyException(x.kind)) throw conflict('COD_EXCEPTION_NEEDS_EVIDENCE');
      await this.shipments.resolveException(t, id, auth.userId, resolution);
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'shipment.exception_resolved', entityType: 'shipment_exception', entityId: id, data: { kind: x.kind, resolution } });
      const after = await this.shipments.getException(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}

export const isTerminal = (s: ShipmentStatus): boolean => TERMINAL.includes(s);
