import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import type { Money } from '../../../shared/domain/money';
import { AppError, conflict, forbidden, invalid } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository } from '../../customers/application/ports';
import { CurrentRoles } from '../../identity/application/current-roles';
import { ApplyOrderChange } from '../../orders/application/apply-change';
import { OrderService } from '../../orders/application/order-service';
import type { OrderRow } from '../../orders/application/ports';
import { SubmitApprovedItem } from '../../shipping/application/submit-approved-item';
import { cancelRefusal } from '../domain/cancellation';
import { APPROVER_PERMISSION, approverRefusal, changedParts, lastAbout, needsCod, propose, sameParcel, takesGoodsOut, type FailureReason, type Outcome, type Part, type Wish } from '../domain/change';
import { readBefore, readChange, storeContent } from './content';
import { ChangeRequestDesk, assertNoContactData, assertUndecided } from './desk';
import type { ChangeRequestRow } from './ports';
import { SettleCancellation } from './settle-cancellation';
import { ChangeSituation, assertAllowed, refusal } from './situation';
import { toOrderChange, type ChangeRequestSummary } from './views';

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
      const o = await this.desk.orderToAsk(t, orderId, p.orderVersion);
      await holdCustomer(this.customers, t, o.customerId);
      const s = await this.situation.read(t, auth, o);
      await this.desk.assertNoneOpen(t, orderId);

      const { addressId, noPickupOnPortal, ...rest } = p;
      const wish: Wish = { ...rest, ...(addressId ? { address: await this.service.addressOf(t, auth, o.customerId, addressId) } : {}) };
      const parts = changedParts(wish);
      const noPickupStated = noPickupOnPortal && !s.parcel.tracked && takesGoodsOut(parts);
      this.situation.check(s, { parts, undoParts: wish.undo, noPickupStated });
      const proposed = propose(s.now, s.held, wish);
      if (!proposed.ok) throw refusal(proposed);
      await this.apply.codWith(t, o, s.items, proposed.proposal);

      return this.desk.enter(t, auth, o, s.parcel, {
        kind: 'CHANGE',
        noPickupStated,
        parts: proposed.parts,
        undoParts: proposed.undoParts,
        content: storeContent(this.pii, auth.tenantId, { held: s.held, basis: s.basis, exact: s.exact, proposal: proposed.proposal, lines: s.now.lines }),
        reason: p.reason,
      });
    });
  }
}

export interface DecideInput {
  decision: 'APPROVE' | 'REJECT';
  note: string | null;
}

/**
 * Decides about a request (ADR-016 §3.3, §3.6, 11.E-B3 and B8). An approval looks at everything again as it is now. In the same
 * transaction it puts a change into the order, or takes a cancellation as far as it goes; no carrier is called. A refusal leaves the
 * request open and is written down in a transaction of its own (W-4).
 */
@Injectable()
export class DecideOrderChange {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly situation: ChangeSituation,
    private readonly roles: CurrentRoles,
    private readonly apply: ApplyOrderChange,
    private readonly submissions: SubmitApprovedItem,
    private readonly settle: SettleCancellation,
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

    if (p.decision === 'APPROVE') {
      this.desk.assertSeen(o, r.orderVersion);
      await (r.kind === 'CHANGE' ? this.checkChange(t, auth, o, r) : this.checkCancellation(t, r));
    }
    await this.desk.requests.decide(t, id, { status: p.decision === 'APPROVE' ? 'APPROVED' : 'REJECTED', by: auth.userId, note: p.note });
    await this.desk.record(t, auth, o.id, p.decision === 'APPROVE' ? 'change_approved' : 'change_rejected', { changeRequestId: id, kind: r.kind });
    if (p.decision === 'APPROVE') await (r.kind === 'CHANGE' ? this.change(t, auth, o, r) : this.settle.execute(t, auth, o, r));
    await this.desk.announce(t, auth, 'order.change_decided', r);
    return this.desk.views.byId(t, id);
  }

  /** The person who asked saw an order and a parcel. Both have to be the same still, and the parcel has to allow the change now. */
  private async checkChange(t: Tx, auth: AuthContext, o: OrderRow, r: ChangeRequestRow): Promise<void> {
    const s = await this.situation.read(t, auth, o);
    const { basis } = readBefore(this.pii, auth.tenantId, r);
    if (!sameParcel(s.parcel, r) || [...r.parts, ...r.undoParts].some((part) => s.basis[part] !== basis[part])) throw conflict('CHANGE_REQUEST_OUTDATED');
    this.situation.check(s, r);
  }

  private async change(t: Tx, auth: AuthContext, o: OrderRow, r: ChangeRequestRow): Promise<void> {
    // 11.E-B3: the failed row ends here, so the order is free again; its next version has the change and needs its own approval.
    if (r.parcelState === 'SENDING_FAILED' && !(await this.submissions.closeForChange(t, auth, r.resultId!))) throw conflict('CARRIER_OUTCOME_UNKNOWN');
    const { contentVersion, finalCod } = await this.apply.execute(t, auth, o, toOrderChange(readChange(this.pii, auth.tenantId, r)), r);
    await this.desk.requests.markApplied(t, r.id, { contentVersion, codAfter: finalCod.toString() });
  }

  /** The same for a cancellation. A parcel that has come back only since was picked up in between, which nobody knew who asked. */
  private async checkCancellation(t: Tx, r: ChangeRequestRow): Promise<void> {
    const parcel = await this.situation.parcel(t, r.orderId);
    if (!sameParcel(parcel, r) || (parcel.state === 'RETURNED' && r.parcelState !== 'RETURNED')) throw conflict('CHANGE_REQUEST_OUTDATED');
    assertAllowed(cancelRefusal(parcel.state));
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
      if (r.kind !== 'CHANGE') throw conflict('NOT_A_CHANGE');
      if (r.status !== 'APPLIED') throw conflict('CHANGE_NOT_APPLIED', { status: r.status });
      if (!r.parts.includes(p.part)) throw conflict('PART_NOT_CHANGED', { part: p.part });
      const seen = await this.situation.onPortal(t, o.id);
      if (!seen?.applied.some((c) => c.id === id)) throw conflict('NOTHING_ON_PORTAL');
      const last = lastAbout(p.part, seen.applied)!;
      if (last.id !== id) throw conflict('CHANGED_AGAIN', { changeRequestId: last.id });
      if (p.outcome === 'SUCCEEDED' && needsCod(p.part)) await this.checkCod(t, o, r, p.codOnPortal);

      const { part, outcome, reason, note } = p;
      await this.desk.writeOutcome(t, auth, r, seen.parcel, { part, outcome, reason, codOnPortal: p.codOnPortal?.toString() ?? null, note, source: { recordedBy: auth.userId } });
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
