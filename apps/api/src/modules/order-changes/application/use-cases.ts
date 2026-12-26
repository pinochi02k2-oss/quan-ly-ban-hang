import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { Money } from '../../../shared/domain/money';
import { AppError, conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository } from '../../customers/application/ports';
import { CurrentRoles } from '../../identity/application/current-roles';
import { ApplyOrderChange } from '../../orders/application/apply-change';
import { OrderService, versionConflict } from '../../orders/application/order-service';
import { OrderRepository, type OrderRow } from '../../orders/application/ports';
import { Outbox } from '../../outbox/application/outbox.port';
import { SubmitApprovedItem } from '../../shipping/application/submit-approved-item';
import { APPROVER_PERMISSION, approverRefusal, changedParts, lastAbout, needsCod, propose, sameParcel, takesGoodsOut, type FailureReason, type Outcome, type Part, type Wish } from '../domain/change';
import { readBefore, readChange, storeContent } from './content';
import { ChangeRequestRepository, type ChangeRequestRow } from './ports';
import { ChangeSituation, refusal } from './situation';
import { ReadChangeRequests, toOrderChange, type ChangeRequestSummary } from './views';

const assertNoContactData = (text: string | null | undefined): void => {
  if (text && containsContactData(text)) throw invalid('CONTACT_DATA_IN_NOTE');
};

/** What every write needs: the request under the lock of its order, and the entry in the audit log about that order. */
@Injectable()
export class ChangeRequestDesk {
  constructor(
    readonly requests: ChangeRequestRepository,
    readonly orders: OrderRepository,
    readonly views: ReadChangeRequests,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  /** The order first, then the request: everybody who writes one takes these two locks in this order. */
  async open(t: Tx, id: string): Promise<{ o: OrderRow; r: ChangeRequestRow }> {
    const known = await this.requests.get(t, id);
    if (!known) throw notFound();
    const o = await this.orders.getOrder(t, known.orderId, true);
    const r = await this.requests.get(t, id, true);
    if (!o || !r) throw notFound();
    return { o, r };
  }

  record(t: Tx, auth: AuthContext, orderId: string, action: string, data: Record<string, unknown>): Promise<void> {
    return this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: `order.${action}`, entityType: 'order', entityId: orderId, data });
  }

  async announce(t: Tx, auth: AuthContext, topic: 'order.change_requested' | 'order.change_decided', r: Pick<ChangeRequestRow, 'id' | 'orderId' | 'kind'>): Promise<void> {
    await this.outbox.enqueue(t, auth.tenantId, topic, { orderId: r.orderId, changeRequestId: r.id, kind: r.kind });
  }
}

const assertUndecided = (r: ChangeRequestRow): void => {
  if (r.status !== 'REQUESTED') throw conflict('CHANGE_REQUEST_NOT_OPEN', { status: r.status });
};

export interface AskInput extends Omit<Wish, 'address'> {
  /** The order that the person saw. In the body, because the key of an idempotent call does not cover a header (IDEM-10). */
  orderVersion: number;
  reason: string;
  addressId?: string;
  noPickupOnPortal: boolean;
}

/**
 * Asks for a change of an order that a carrier has (ADR-016 §3.3 point 6, 11.E-B1, B7 to B9, B11). Nothing changes yet and no carrier is
 * called; what is asked for is written down with what the parcel holds. Whoever may change orders may ask, an operator too.
 */
@Injectable()
export class RequestOrderChange {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly situation: ChangeSituation,
    private readonly service: OrderService,
    private readonly customers: CustomerRepository,
    private readonly apply: ApplyOrderChange,
    private readonly pii: PiiCipher,
  ) {}

  async execute(auth: AuthContext, orderId: string, p: AskInput): Promise<ChangeRequestSummary> {
    assertNoContactData(p.reason);
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.desk.orders.getOrder(t, orderId, true);
      if (!o) throw notFound();
      this.service.assertMutable(o);
      if (o.version !== p.orderVersion) throw versionConflict();
      await holdCustomer(this.customers, t, o.customerId);
      const s = await this.situation.read(t, auth, o);
      const other = await this.desk.requests.openOf(t, orderId);
      if (other) throw conflict('CHANGE_REQUEST_OPEN', { changeRequestId: other.id });

      const { addressId, noPickupOnPortal, ...rest } = p;
      const wish: Wish = { ...rest, ...(addressId ? { address: await this.service.addressOf(t, auth, o.customerId, addressId) } : {}) };
      const parts = changedParts(wish);
      const noPickupStated = noPickupOnPortal && !s.parcel.tracked && takesGoodsOut(parts);
      this.situation.check(s, { parts, undoParts: wish.undo, noPickupStated });
      const proposed = propose(s.now, s.held, wish);
      if (!proposed.ok) throw refusal(proposed);
      await this.apply.codWith(t, o, s.items, proposed.proposal);

      const { parcel } = s;
      const id = await this.desk.requests.insert(t, {
        tenantId: auth.tenantId,
        orderId,
        orderVersion: o.version,
        exportItemId: parcel.exportItemId,
        itemHash: parcel.itemHash,
        resultId: parcel.resultId,
        adoptionId: parcel.adoptionId,
        carrierCode: parcel.carrierCode,
        waybill: parcel.waybill,
        codSent: parcel.codSent,
        parcelState: parcel.state,
        parcelTracked: parcel.tracked,
        noPickupStated,
        parts: proposed.parts,
        undoParts: proposed.undoParts,
        ...storeContent(this.pii, auth.tenantId, { held: s.held, basis: s.basis, exact: s.exact, proposal: proposed.proposal, lines: s.now.lines }),
        reason: p.reason,
        requestedBy: auth.userId,
      });
      const kind = 'CHANGE';
      await this.desk.record(t, auth, orderId, 'change_requested', { changeRequestId: id, kind, parts: proposed.parts, undoParts: proposed.undoParts, orderVersion: o.version, parcelState: parcel.state, parcelTracked: parcel.tracked, noPickupStated });
      await this.desk.announce(t, auth, 'order.change_requested', { id, orderId, kind });
      return this.desk.views.byId(t, id);
    });
  }
}

export interface DecideInput {
  decision: 'APPROVE' | 'REJECT';
  note: string | null;
}

/**
 * Decides about a request (ADR-016 §3.3 point 6, §3.6, 11.E-B3 and B8). An approval looks at everything again as it is now and puts the
 * change into the order in the same transaction; no carrier is called. A refusal leaves the request open and is written down in a
 * transaction of its own (W-4).
 */
@Injectable()
export class DecideOrderChange {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly situation: ChangeSituation,
    private readonly roles: CurrentRoles,
    private readonly service: OrderService,
    private readonly apply: ApplyOrderChange,
    private readonly submissions: SubmitApprovedItem,
    private readonly pii: PiiCipher,
  ) {}

  async execute(auth: AuthContext, id: string, p: DecideInput): Promise<ChangeRequestSummary> {
    if (p.decision === 'REJECT' && !p.note) throw invalid('NOTE_REQUIRED');
    assertNoContactData(p.note);
    try {
      return await this.tx.inTenant(auth, (t) => this.decide(t, auth, id, p));
    } catch (e) {
      if (e instanceof AppError && e.kind !== 'NOT_FOUND') await this.writeRefusal(auth, id, p.decision, e.code);
      throw e;
    }
  }

  private async decide(t: Tx, auth: AuthContext, id: string, p: DecideInput): Promise<ChangeRequestSummary> {
    const operator = auth.actor.kind === 'operator';
    const roles = operator ? [] : await this.roles.hold(t, auth);
    const { o, r } = await this.desk.open(t, id);
    const refused = approverRefusal({ operator, mayApprove: auth.permissions.has(APPROVER_PERMISSION), roles, userId: auth.userId, requestedBy: r.requestedBy });
    if (refused) throw forbidden(refused);
    assertUndecided(r);

    if (p.decision === 'APPROVE') await this.checkAgain(t, auth, o, r);
    await this.desk.requests.decide(t, id, { status: p.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', by: auth.userId, note: p.note });
    await this.desk.record(t, auth, o.id, p.decision === 'APPROVE' ? 'change_approved' : 'change_rejected', { changeRequestId: id, kind: r.kind });
    if (p.decision === 'APPROVE') {
      // 11.E-B3: the failed row ends here, so the order is free again; its next version has the change and needs its own approval.
      if (r.parcelState === 'SENDING_FAILED' && !(await this.submissions.closeForChange(t, auth, r.resultId!))) throw conflict('CARRIER_OUTCOME_UNKNOWN');
      const { contentVersion, finalCod } = await this.apply.execute(t, auth, o, toOrderChange(readChange(this.pii, auth.tenantId, r)), r);
      await this.desk.requests.markApplied(t, id, { contentVersion, codAfter: finalCod.toString() });
    }
    await this.desk.announce(t, auth, 'order.change_decided', r);
    return this.desk.views.byId(t, id);
  }

  /** The person who asked saw an order and a parcel. Both have to be the same still, and the parcel has to allow the change now. */
  private async checkAgain(t: Tx, auth: AuthContext, o: OrderRow, r: ChangeRequestRow): Promise<void> {
    this.service.assertMutable(o);
    if (o.version !== r.orderVersion) throw versionConflict();
    const s = await this.situation.read(t, auth, o);
    const { basis } = readBefore(this.pii, auth.tenantId, r);
    if (!sameParcel(s.parcel, r) || [...r.parts, ...r.undoParts].some((part) => s.basis[part] !== basis[part])) throw conflict('CHANGE_REQUEST_OUTDATED');
    this.situation.check(s, r);
  }

  private writeRefusal(auth: AuthContext, id: string, decision: DecideInput['decision'], reason: string): Promise<void> {
    return this.tx.inTenant(auth, async (t) => {
      const r = await this.desk.requests.get(t, id);
      if (r) await this.desk.record(t, auth, r.orderId, 'change_decision_refused', { changeRequestId: id, decision, reason, actorKind: auth.actor.kind });
    });
  }
}

/** Takes back a request that nobody has decided about (11.E-B1). Whoever may change orders may, not only the person who asked. */
@Injectable()
export class WithdrawOrderChange {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
  ) {}

  async execute(auth: AuthContext, id: string, reason: string): Promise<ChangeRequestSummary> {
    assertNoContactData(reason);
    return this.tx.inTenant(auth, async (t) => {
      const { r } = await this.desk.open(t, id);
      assertUndecided(r);
      await this.desk.requests.withdraw(t, id, { by: auth.userId, reason });
      await this.desk.record(t, auth, r.orderId, 'change_withdrawn', { changeRequestId: id, kind: r.kind });
      return this.desk.views.byId(t, id);
    });
  }
}

export interface OutcomeInput {
  part: Part;
  outcome: Outcome;
  reason: FailureReason | null;
  codOnPortal: Money | null;
  note: string | null;
}

/**
 * Writes down what the carrier did with one part of an applied change on its portal (11.E-B10). The order does not move. An outcome is
 * about the parcel that counts now; a later one corrects it.
 */
@Injectable()
export class RecordChangeOutcome {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly situation: ChangeSituation,
    private readonly apply: ApplyOrderChange,
  ) {}

  async execute(auth: AuthContext, id: string, p: OutcomeInput): Promise<ChangeRequestSummary> {
    assertNoContactData(p.note);
    return this.tx.inTenant(auth, async (t) => {
      const { o, r } = await this.desk.open(t, id);
      if (r.status !== 'APPLIED') throw conflict('CHANGE_NOT_APPLIED', { status: r.status });
      if (!r.parts.includes(p.part)) throw conflict('PART_NOT_CHANGED', { part: p.part });
      const seen = await this.situation.onPortal(t, o.id);
      if (!seen?.applied.some((c) => c.id === id)) throw conflict('NOTHING_ON_PORTAL');
      const last = lastAbout(p.part, seen.applied)!;
      if (last.id !== id) throw conflict('CHANGED_AGAIN', { changeRequestId: last.id });
      if (p.outcome === 'SUCCEEDED' && needsCod(p.part)) await this.checkCod(t, o, r, p.codOnPortal);

      const codOnPortal = p.codOnPortal?.toString() ?? null;
      const { resultId, adoptionId } = seen.parcel;
      await this.desk.requests.addOutcome(t, { tenantId: auth.tenantId, requestId: id, orderId: o.id, resultId, adoptionId, part: p.part, outcome: p.outcome, reason: p.reason, codOnPortal, note: p.note, recordedBy: auth.userId });
      await this.desk.record(t, auth, o.id, 'change_outcome_recorded', { changeRequestId: id, part: p.part, outcome: p.outcome, reason: p.reason, codOnPortal });
      return this.desk.views.byId(t, id);
    });
  }

  /** The portal has to show the COD that the change led to, or the one of now if a payment has moved it since. */
  private async checkCod(t: Tx, o: OrderRow, r: ChangeRequestRow, codOnPortal: Money | null): Promise<void> {
    if (!codOnPortal) throw invalid('COD_ON_PORTAL_MISSING');
    const codNow = await this.apply.codWith(t, o, await this.desk.orders.itemsFor(t, [o.id]), {});
    if (!codOnPortal.equals(codNow) && codOnPortal.toString() !== r.codAfter) throw conflict('COD_ON_PORTAL_DIFFERS', { codAfter: r.codAfter, codNow });
  }
}
