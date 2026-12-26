import { Injectable } from '@nestjs/common';
import { AppError, conflict, invalid } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import type { Tx } from '../../../shared/application/transaction';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { OrderService, type TenantRef } from '../../orders/application/order-service';
import { OrderRepository, type ItemRow, type OrderRow } from '../../orders/application/ports';
import { OrderParcels } from '../../shipping/application/parcel';
import { PARTS, basisOf, heldAsOrdered, lastAbout, parcelRefusal, takesGoodsOut, type AppliedChange, type HeldContent, type OrderContent, type ParcelRef, type ParcelState, type Part, type Refusal } from '../domain/change';
import { heldOf, readBefore } from './content';
import { ChangeRequestRepository, type ChangeRequestRow } from './ports';

export const refusal = (r: Refusal): AppError => (r.kind === 'invalid' ? invalid(r.code, r.details) : conflict(r.code, r.details));
export const assertAllowed = (r: Refusal | null): void => {
  if (r) throw refusal(r);
};

/** What a request is about: the parcel that counts, or a sending that failed for certain. */
export interface Parcel extends ParcelRef {
  exportItemId: string;
  itemHash: string;
  /** The content of the order that was frozen for it. */
  contentVersion: number;
  carrierCode: string;
  waybill: string | null;
  codSent: string;
  state: ParcelState;
  tracked: boolean;
}

/** An order that a carrier has, what the parcel holds of it, and where each part of that was read. */
export interface Situation {
  items: ItemRow[];
  now: OrderContent;
  parcel: Parcel;
  held: HeldContent;
  basis: Record<Part, string>;
  exact: boolean;
  applied: AppliedChange[];
}

/** The facts and the checks that asking for a change and approving it share (ADR-016 §3.10, 11.E-B2, B7 and B9). */
@Injectable()
export class ChangeSituation {
  constructor(
    private readonly orders: OrderRepository,
    private readonly service: OrderService,
    private readonly parcels: OrderParcels,
    private readonly gate: SubmissionGate,
    private readonly requests: ChangeRequestRepository,
    private readonly pii: PiiCipher,
  ) {}

  /** Refuses an order that no request can be about at this moment. The caller holds its lock. */
  async parcel(t: Tx, orderId: string): Promise<Parcel> {
    const onHold = await this.parcels.onHold(t, orderId);
    const p = await this.parcels.of(t, orderId);
    if (p.kind === 'NONE' && !onHold) throw conflict('ORDER_NOT_LOCKED');
    if (p.kind === 'NONE' || onHold) throw conflict('ORDER_HOLD_OPEN');
    if (p.kind === 'UNKNOWN') throw conflict('CARRIER_OUTCOME_UNKNOWN', { status: p.status });

    const { resultId, adoptionId, exportItemId, carrierCode, codSent } = p;
    const sent = { resultId, adoptionId, exportItemId, ...(await this.gate.frozenItem(t, exportItemId)), carrierCode, codSent };
    // 11.E-B3: after a failed sending nothing is at the carrier.
    return p.kind === 'FAILED' ? { ...sent, waybill: null, state: 'SENDING_FAILED', tracked: true } : { ...sent, waybill: p.waybill, state: p.status ?? 'NO_SHIPMENT', tracked: p.tracked };
  }

  /** The order with what the parcel holds of it, for a change. Refuses as `parcel` does. */
  async read(t: Tx, auth: TenantRef, o: OrderRow): Promise<Situation> {
    const parcel = await this.parcel(t, o.id);
    const items = await this.orders.itemsFor(t, [o.id]);
    const now: OrderContent = {
      address: this.service.shipTo(auth, o),
      notes: o.notes,
      lines: items.map((i) => ({ itemId: i.id, sku: i.sku, name: i.productName, unitPrice: i.unitPrice, quantity: i.quantity, lineDiscount: i.lineDiscount, status: i.status })),
      shippingFee: o.shippingFee,
      orderDiscount: o.orderDiscount,
    };
    // There is only the order as it is.
    if (parcel.state === 'SENDING_FAILED') return { items, now, parcel, held: heldAsOrdered(now), basis: { ADDRESS: 'ORDER', NOTES: 'ORDER', GOODS: 'ORDER', MONEY: 'ORDER' }, exact: true, applied: [] };

    const { rows, applied } = await this.since(t, o.id, parcel.contentVersion);
    const basis = Object.fromEntries(PARTS.map((part) => [part, basisOf(part, applied, parcel)])) as Record<Part, string>;
    const held = heldAsOrdered(now);
    const readFrom = <P extends Part>(part: P) => {
      const r = rows.find((x) => x.id === basis[part]);
      if (r) held[part] = heldOf(readBefore(this.pii, auth.tenantId, r).content)[part];
    };
    for (const part of PARTS) readFrom(part);
    // Every applied change raises the content by one; more than that came in another way.
    return { items, now, parcel, held, basis, exact: o.contentVersion === parcel.contentVersion + rows.length, applied };
  }

  /** The parcel that counts, with the changes that its content does not have. Undefined when no carrier has a parcel of the order. */
  async onPortal(t: Tx, orderId: string): Promise<{ parcel: ParcelRef; applied: AppliedChange[] } | undefined> {
    const p = await this.parcels.of(t, orderId);
    if (p.kind !== 'PARCEL') return undefined;
    const { contentVersion } = await this.gate.frozenItem(t, p.exportItemId);
    return { parcel: p, applied: (await this.since(t, orderId, contentVersion)).applied };
  }

  /** The changes that were applied after this content of the order had been frozen, with what the carrier did with each part of them. */
  private async since(t: Tx, orderId: string, contentVersion: number): Promise<{ rows: ChangeRequestRow[]; applied: AppliedChange[] }> {
    const rows = await this.requests.appliedSince(t, orderId, contentVersion);
    const portal = await this.requests.portalOf(t, rows.map((r) => r.id));
    const applied = rows.map((r): AppliedChange => ({
      id: r.id,
      parts: r.parts,
      undoParts: r.undoParts,
      parcel: r,
      outcomes: Object.fromEntries((portal.get(r.id) ?? []).flatMap((x) => (x.outcome ? [[x.part, x.outcome]] : []))),
    }));
    return { rows, applied };
  }

  /** Whether the parcel allows these parts now, and whether it is known what it holds of them. */
  check(s: Situation, p: { parts: readonly Part[]; undoParts: readonly Part[]; noPickupStated: boolean }): void {
    assertAllowed(parcelRefusal(s.parcel.state, p.parts, p.undoParts));
    for (const part of [...p.parts, ...p.undoParts]) if (s.basis[part] === 'UNKNOWN') throw conflict('CHANGE_OUTCOME_MISSING', { part, changeRequestId: lastAbout(part, s.applied)!.id });
    if (takesGoodsOut(p.parts) && !s.parcel.tracked && !p.noPickupStated) throw conflict('PICKUP_STATEMENT_NEEDED');
  }
}
