import { Injectable } from '@nestjs/common';
import { AppError, conflict, invalid } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import type { Tx } from '../../../shared/application/transaction';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { OrderService, type TenantRef } from '../../orders/application/order-service';
import { OrderRepository, type ItemRow, type OrderRow } from '../../orders/application/ports';
import { OrderParcels, type OrderParcel } from '../../shipping/application/parcel';
import { PARTS, basisOf, heldAsOrdered, lastAbout, parcelRefusal, takesGoodsOut, type AppliedChange, type HeldContent, type OrderContent, type ParcelRef, type ParcelState, type Part, type Refusal } from '../domain/change';
import { heldOf, readBefore } from './content';
import { ChangeRequestRepository, type ChangeRequestRow } from './ports';

export const refusal = (r: Refusal): AppError => (r.kind === 'invalid' ? invalid(r.code, r.details) : conflict(r.code, r.details));

export interface Parcel extends ParcelRef {
  exportItemId: string;
  itemHash: string;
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
  async read(t: Tx, auth: TenantRef, o: OrderRow): Promise<Situation> {
    const onHold = await this.parcels.onHold(t, o.id);
    const p = await this.parcels.of(t, o.id);
    if (p.kind === 'NONE' && !onHold) throw conflict('ORDER_NOT_LOCKED');
    if (p.kind === 'NONE' || onHold) throw conflict('ORDER_HOLD_OPEN');
    if (p.kind === 'UNKNOWN') throw conflict('CARRIER_OUTCOME_UNKNOWN', { status: p.status });

    const items = await this.orders.itemsFor(t, [o.id]);
    const now: OrderContent = {
      address: this.service.shipTo(auth, o),
      notes: o.notes,
      lines: items.map((i) => ({ itemId: i.id, sku: i.sku, name: i.productName, unitPrice: i.unitPrice, quantity: i.quantity, lineDiscount: i.lineDiscount, status: i.status })),
      shippingFee: o.shippingFee,
      orderDiscount: o.orderDiscount,
    };
    if (p.kind === 'FAILED') {
      // 11.E-B3: nothing is at the carrier, so there is only the order as it is.
      const { itemHash } = await this.gate.frozenItem(t, p.exportItemId);
      const parcel: Parcel = { resultId: p.resultId, adoptionId: null, exportItemId: p.exportItemId, itemHash, carrierCode: p.carrierCode, waybill: null, codSent: p.codSent, state: 'SENDING_FAILED', tracked: true };
      return { items, now, parcel, held: heldAsOrdered(now), basis: { ADDRESS: 'ORDER', NOTES: 'ORDER', GOODS: 'ORDER', MONEY: 'ORDER' }, exact: true, applied: [] };
    }

    const { frozen, rows, applied } = await this.since(t, o.id, p);
    const parcel: Parcel = { resultId: p.resultId, adoptionId: p.adoptionId, exportItemId: p.exportItemId, itemHash: frozen.itemHash, carrierCode: p.carrierCode, waybill: p.waybill, codSent: p.codSent, state: p.status ?? 'NO_SHIPMENT', tracked: p.tracked };
    const basis = Object.fromEntries(PARTS.map((part) => [part, basisOf(part, applied, parcel)])) as Record<Part, string>;
    const held = heldAsOrdered(now);
    const readFrom = <P extends Part>(part: P) => {
      const r = rows.find((x) => x.id === basis[part]);
      if (r) held[part] = heldOf(readBefore(this.pii, auth.tenantId, r).content)[part];
    };
    for (const part of PARTS) readFrom(part);
    // Every applied change raises the content by one; more than that came in another way.
    return { items, now, parcel, held, basis, exact: o.contentVersion === frozen.contentVersion + rows.length, applied };
  }

  /** The parcel that counts, with the changes that its content does not have. Undefined when no carrier has a parcel of the order. */
  async onPortal(t: Tx, orderId: string): Promise<{ parcel: ParcelRef; applied: AppliedChange[] } | undefined> {
    const p = await this.parcels.of(t, orderId);
    return p.kind === 'PARCEL' ? { parcel: p, applied: (await this.since(t, orderId, p)).applied } : undefined;
  }

  /** The changes that were applied after the content of the parcel had been frozen, with what the carrier did with each part of them. */
  private async since(t: Tx, orderId: string, p: Extract<OrderParcel, { kind: 'PARCEL' }>): Promise<{ frozen: { contentVersion: number; itemHash: string }; rows: ChangeRequestRow[]; applied: AppliedChange[] }> {
    const frozen = await this.gate.frozenItem(t, p.exportItemId);
    const rows = await this.requests.appliedSince(t, orderId, frozen.contentVersion);
    const portal = await this.requests.portalOf(t, rows.map((r) => r.id));
    const applied = rows.map((r): AppliedChange => ({
      id: r.id,
      parts: r.parts,
      undoParts: r.undoParts,
      parcel: r,
      outcomes: Object.fromEntries((portal.get(r.id) ?? []).flatMap((x) => (x.outcome ? [[x.part, x.outcome]] : []))),
    }));
    return { frozen, rows, applied };
  }

  /** Whether the parcel allows these parts now, and whether it is known what it holds of them. */
  check(s: Situation, p: { parts: readonly Part[]; undoParts: readonly Part[]; noPickupStated: boolean }): void {
    const r = parcelRefusal(s.parcel.state, p.parts, p.undoParts);
    if (r) throw refusal(r);
    for (const part of [...p.parts, ...p.undoParts]) if (s.basis[part] === 'UNKNOWN') throw conflict('CHANGE_OUTCOME_MISSING', { part, changeRequestId: lastAbout(part, s.applied)!.id });
    if (takesGoodsOut(p.parts) && !s.parcel.tracked && !p.noPickupStated) throw conflict('PICKUP_STATEMENT_NEEDED');
  }
}
