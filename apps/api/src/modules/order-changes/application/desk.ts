import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { conflict, invalid, notFound } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { OrderService, versionConflict } from '../../orders/application/order-service';
import { OrderRepository, type OrderRow } from '../../orders/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import type { CancellationFailure } from '../domain/cancellation';
import type { ParcelRef } from '../domain/change';
import { ChangeRequestRepository, type ChangeRequestRow, type NewChangeRequest, type NewOutcome } from './ports';
import type { Parcel } from './situation';
import { ReadChangeRequests, type ChangeRequestSummary } from './views';

/** Who acts. Nobody, when a request goes on because something that it waited for has happened. */
export interface Actor {
  tenantId: string;
  userId: string | null;
}

export const assertNoContactData = (text: string | null | undefined): void => {
  if (text && containsContactData(text)) throw invalid('CONTACT_DATA_IN_NOTE');
};

export const assertUndecided = (r: ChangeRequestRow): void => {
  if (r.status !== 'REQUESTED') throw conflict('CHANGE_REQUEST_NOT_OPEN', { status: r.status });
};

/** What the use cases about requests share: the locks, and what is written down with every step. */
@Injectable()
export class ChangeRequestDesk {
  constructor(
    readonly requests: ChangeRequestRepository,
    readonly orders: OrderRepository,
    readonly views: ReadChangeRequests,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** The order that somebody asks about, locked and as they saw it. */
  async orderToAsk(t: Tx, orderId: string, version: number): Promise<OrderRow> {
    const o = await this.orders.getOrder(t, orderId, true);
    if (!o) throw notFound();
    this.assertSeen(o, version);
    return o;
  }

  assertSeen(o: OrderRow, version: number): void {
    this.service.assertMutable(o);
    if (o.version !== version) throw versionConflict();
  }

  async assertNoneOpen(t: Tx, orderId: string): Promise<void> {
    const other = await this.requests.openOf(t, orderId);
    if (other) throw conflict('CHANGE_REQUEST_OPEN', { changeRequestId: other.id });
  }

  /** Writes a new request down and lets the approvers know. */
  async enter(t: Tx, auth: AuthContext, o: OrderRow, parcel: Parcel, p: Pick<NewChangeRequest, 'kind' | 'noPickupStated' | 'parts' | 'undoParts' | 'content' | 'reason'>): Promise<ChangeRequestSummary> {
    const { exportItemId, itemHash, resultId, adoptionId, carrierCode, waybill, codSent, state: parcelState, tracked: parcelTracked } = parcel;
    const id = await this.requests.insert(t, { ...p, tenantId: auth.tenantId, orderId: o.id, orderVersion: o.version, exportItemId, itemHash, resultId, adoptionId, carrierCode, waybill, codSent, parcelState, parcelTracked, requestedBy: auth.userId });
    const { kind, parts, undoParts, noPickupStated } = p;
    await this.record(t, auth, o.id, 'change_requested', { changeRequestId: id, kind, parts, undoParts, orderVersion: o.version, parcelState, parcelTracked, noPickupStated });
    await this.announce(t, auth, 'order.change_requested', { id, orderId: o.id, kind });
    return this.views.byId(t, id);
  }

  /** The order first, then the request: everybody who writes one takes these two locks in this order. */
  async open(t: Tx, id: string): Promise<{ o: OrderRow; r: ChangeRequestRow }> {
    const known = await this.requests.get(t, id);
    if (!known) throw notFound();
    const o = await this.orders.getOrder(t, known.orderId, true);
    const r = await this.requests.get(t, id, true);
    if (!o || !r) throw notFound();
    return { o, r };
  }

  /** One more outcome of a request, about this parcel. */
  async writeOutcome(t: Tx, by: Actor, r: ChangeRequestRow, { resultId, adoptionId }: ParcelRef, p: Omit<NewOutcome, 'tenantId' | 'requestId' | 'orderId' | keyof ParcelRef>): Promise<void> {
    await this.requests.addOutcome(t, { tenantId: by.tenantId, requestId: r.id, orderId: r.orderId, resultId, adoptionId, ...p });
    const { part, outcome, reason, codOnPortal, parcelEnd, evidence, source } = p;
    await this.record(t, by, r.orderId, 'change_outcome_recorded', { changeRequestId: r.id, part, outcome, reason, codOnPortal, parcelEnd, evidenceSha256: evidence?.sha256, ...('shipmentEventId' in source ? source : {}) });
  }

  /** The end of a cancellation: the order is cancelled, or nothing came of it. */
  async end(t: Tx, by: Actor, r: ChangeRequestRow, status: 'APPLIED' | 'FAILED', reason?: CancellationFailure): Promise<void> {
    await (status === 'APPLIED' ? this.requests.markApplied(t, r.id, null) : this.requests.markFailed(t, r.id));
    await this.record(t, by, r.orderId, 'change_ended', { changeRequestId: r.id, kind: r.kind, status, reason });
  }

  record(t: Tx, by: Actor, orderId: string, action: string, data: Record<string, unknown>): Promise<void> {
    return this.audit.record(t, { tenantId: by.tenantId, actorUserId: by.userId, action: `order.${action}`, entityType: 'order', entityId: orderId, data });
  }

  async announce(t: Tx, by: Actor, topic: 'order.change_requested' | 'order.change_decided' | 'order.change_ended', r: Pick<ChangeRequestRow, 'id' | 'orderId' | 'kind'>): Promise<void> {
    await this.outbox.enqueue(t, by.tenantId, topic, { orderId: r.orderId, changeRequestId: r.id, kind: r.kind });
  }

  /** The person who asked hears that the request has ended, unless they ended it. */
  async announceEnd(t: Tx, by: Actor, r: ChangeRequestRow): Promise<void> {
    if (by.userId !== r.requestedBy) await this.announce(t, by, 'order.change_ended', r);
  }
}
