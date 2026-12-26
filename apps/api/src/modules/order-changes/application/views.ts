import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import type { Money } from '../../../shared/domain/money';
import { AppError, notFound } from '../../../shared/application/errors';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { ApplyOrderChange, type OrderChange } from '../../orders/application/apply-change';
import { OrderRepository } from '../../orders/application/ports';
import type { WaitsFor } from '../domain/cancellation';
import { PARTS, type Part } from '../domain/change';
import { CancellationStanding } from './cancellation-standing';
import { readBefore, readChange, type BeforeView, type ChangeView } from './content';
import { ChangeRequestRepository, type ChangeRequestRow, type OutcomeRow, type PortalPart, type WorkList } from './ports';

/** Every list, and every answer of a write: no personal data and no typed text. */
export interface ChangeRequestSummary extends Pick<ChangeRequestRow, 'id' | 'orderId' | 'kind' | 'status' | 'parts' | 'undoParts' | 'requestedBy' | 'requestedAt' | 'decidedBy' | 'decidedAt' | 'appliedAt' | 'codAfter'> {
  /** The parcel that somebody asked about, as it was then. */
  parcel: { carrierCode: string; waybill: string | null; codSent: string; state: string; tracked: boolean };
  portal: PortalPart[];
  /** What has to happen next. Null when the request has ended and nothing is left to do for it. */
  waitsFor: WaitsFor | null;
}

export interface ChangeRequestDetail extends ChangeRequestSummary, Pick<ChangeRequestRow, 'orderVersion' | 'reason' | 'noPickupStated' | 'decisionNote' | 'withdrawnBy' | 'withdrawnAt' | 'withdrawReason'> {
  /**
   * What the parcel holds. Nobody has said yet what the carrier did with the parts in `unknown`: they are shown as the order had them.
   * Null for a cancellation, as are `exact` and `change`.
   */
  before: (BeforeView & { unknown: Part[] }) | null;
  /** False when the order was also changed in another way since it was sent, so that `before` can differ from the parcel. */
  exact: boolean | null;
  change: ChangeView | null;
  /** `after` is what a change leads to: as it would be now for an open request, as it was for an applied one, otherwise null. */
  cod: { now: Money; after: Money | string | null };
  /** The buyer was erased: address and notes are gone. */
  erased: boolean;
  events: OutcomeRow[];
}

const summary = (r: ChangeRequestRow, portal: PortalPart[], waitsFor: WaitsFor | null): ChangeRequestSummary => ({
  id: r.id,
  orderId: r.orderId,
  kind: r.kind,
  status: r.status,
  parts: r.parts,
  undoParts: r.undoParts,
  parcel: { carrierCode: r.carrierCode, waybill: r.waybill, codSent: r.codSent, state: r.parcelState, tracked: r.parcelTracked },
  requestedBy: r.requestedBy,
  requestedAt: r.requestedAt,
  decidedBy: r.decidedBy,
  decidedAt: r.decidedAt,
  appliedAt: r.appliedAt,
  codAfter: r.codAfter,
  portal,
  waitsFor,
});

/** The stored values of a request, for the order. */
export const toOrderChange = ({ address, notes, goods, money }: ChangeView): OrderChange => ({
  address,
  notes,
  goods: goods?.map(({ itemId, from, to }) => ({ itemId, from, to })),
  money: money && { shippingFee: money.shippingFee, orderDiscount: money.orderDiscount, lines: money.lineDiscounts },
});

@Injectable()
export class ReadChangeRequests {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly requests: ChangeRequestRepository,
    private readonly orders: OrderRepository,
    private readonly apply: ApplyOrderChange,
    private readonly standing: CancellationStanding,
    private readonly pii: PiiCipher,
  ) {}

  ofOrder(auth: AuthContext, orderId: string): Promise<ChangeRequestSummary[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.orders.getOrder(t, orderId))) throw notFound();
      return this.summaries(t, await this.requests.ofOrder(t, orderId));
    });
  }

  page(auth: AuthContext, p: { list: WorkList; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<ChangeRequestSummary>> {
    return this.tx.inTenant(auth, async (t) => {
      const { items, next } = await this.requests.page(t, p.list, p.after, p.limit);
      return { items: await this.summaries(t, items), next };
    });
  }

  /** With the address and the notes: whoever may read an order may read them there as well. */
  get(auth: AuthContext, id: string): Promise<ChangeRequestDetail> {
    return this.tx.inTenant(auth, async (t) => {
      const r = await this.requests.get(t, id);
      const o = r && (await this.orders.getOrder(t, r.orderId));
      if (!r || !o) throw notFound();
      const asked = r.kind === 'CHANGE' ? { ...readBefore(this.pii, auth.tenantId, r), change: readChange(this.pii, auth.tenantId, r) } : null;
      const items = await this.orders.itemsFor(t, [o.id]);
      const preview = (change: ChangeView) =>
        this.apply.codWith(t, o, items, toOrderChange(change)).catch((e: unknown) => {
          if (e instanceof AppError) return null; // it can no longer be approved as it is; the approval gives the reason
          throw e;
        });
      return {
        ...(await this.summaryOf(t, r)),
        orderVersion: r.orderVersion,
        reason: r.reason,
        noPickupStated: r.noPickupStated,
        decisionNote: r.decisionNote,
        withdrawnBy: r.withdrawnBy,
        withdrawnAt: r.withdrawnAt,
        withdrawReason: r.withdrawReason,
        exact: asked && asked.exact,
        before: asked && { ...asked.content, unknown: PARTS.filter((part) => asked.basis[part] === 'UNKNOWN') },
        change: asked && asked.change,
        cod: { now: await this.apply.codWith(t, o, items, {}), after: asked && r.status === 'REQUESTED' ? await preview(asked.change) : r.codAfter },
        erased: r.erased,
        events: await this.requests.outcomesOf(t, r.id),
      };
    });
  }

  async summaryOf(t: Tx, r: ChangeRequestRow): Promise<ChangeRequestSummary> {
    return (await this.summaries(t, [r]))[0]!;
  }

  /** For the answer of a write, in its own transaction. */
  async byId(t: Tx, id: string): Promise<ChangeRequestSummary> {
    const r = await this.requests.get(t, id);
    if (!r) throw new Error(`change request ${id} vanished`);
    return this.summaryOf(t, r);
  }

  private async summaries(t: Tx, rows: ChangeRequestRow[]): Promise<ChangeRequestSummary[]> {
    const portal = await this.requests.portalOf(t, rows.map((r) => r.id));
    const all: ChangeRequestSummary[] = [];
    for (const r of rows) {
      const parts = portal.get(r.id) ?? [];
      all.push(summary(r, parts, await this.waitsFor(t, r, parts)));
    }
    return all;
  }

  private async waitsFor(t: Tx, r: ChangeRequestRow, portal: readonly PortalPart[]): Promise<WaitsFor | null> {
    if (r.status === 'REQUESTED') return 'DECISION';
    if (r.kind === 'CHANGE') return portal.some((p) => p.toDo) ? 'PORTAL' : null;
    const o = r.status === 'APPROVED' ? await this.orders.getOrder(t, r.orderId) : undefined;
    return o ? (await this.standing.of(t, o, r)).waitsFor : null;
  }
}
