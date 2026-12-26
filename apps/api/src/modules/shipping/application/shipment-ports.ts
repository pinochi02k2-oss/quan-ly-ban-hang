import type { Tx } from '../../../shared/application/transaction';
import type { EventOutcome, ShipmentStatus } from '../domain/tracking';

export interface ShipmentRow {
  id: string;
  /** The carrier result of an ordinary shipment; null for a kept late waybill (ADR-016 K-1, origin LATE_WAYBILL_ADOPTION). */
  resultId: string | null;
  /** K-1 (0055): exactly one origin, a carrier result or an adoption of a late waybill. */
  origin: 'CARRIER_RESULT' | 'LATE_WAYBILL_ADOPTION';
  adoptionId: string | null;
  /** K-7: a shipment of an adopted order other than the kept one; tracked as evidence, ignored by the active readers. */
  secondary: boolean;
  versionId: string;
  exportItemId: string;
  orderId: string;
  /** Null for a shipment recorded from a portal import (no account, no tracking feed here). */
  shippingAccountId: string | null;
  carrierCode: string;
  waybill: string;
  status: ShipmentStatus;
  codAmount: string;
  lastEventAt: Date | null;
  /** A person recorded then that the parcel was cancelled or came back, and the carrier has not confirmed it (11.E-B4, 0066). */
  endUnconfirmedSince: Date | null;
  isSimulated: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ShipmentEventRow {
  id: string;
  source: 'WEBHOOK' | 'POLL' | 'MANUAL';
  carrierEventId: string;
  carrierStatusRaw: string;
  normalizedStatus: ShipmentStatus | null;
  occurredAt: Date;
  outcome: EventOutcome;
  receivedAt: Date;
}

export type ExceptionKind = 'INVALID_TRANSITION' | 'UNKNOWN_CARRIER_STATUS' | 'CARRIER_COD_MISMATCH' | 'POST_SUBMISSION_FINANCIAL_CHANGE' | 'COD_REMITTANCE_DIFFERENCE' | 'SECONDARY_SHIPMENT_MOVED' | 'MOVED_AFTER_CANCELLATION';

export interface ShipmentExceptionRow {
  id: string;
  shipmentId: string;
  waybill: string;
  kind: ExceptionKind;
  detail: Record<string, unknown>;
  status: 'OPEN' | 'RESOLVED';
  resolution: string | null;
  resolvedBy: string | null;
  createdAt: Date;
  resolvedAt: Date | null;
}

export interface LiveCarrierRow {
  id: string;
  status: string;
  codSent: string;
  codAccepted: string | null;
}

export abstract class ShipmentRepository {
  /** Undefined when the submission already has its shipment (idempotent). */
  abstract insert(tx: Tx, s: Omit<ShipmentRow, 'id' | 'resultId' | 'origin' | 'adoptionId' | 'secondary' | 'status' | 'lastEventAt' | 'endUnconfirmedSince' | 'createdAt' | 'updatedAt'> & { tenantId: string; resultId: string }): Promise<string | undefined>;
  /** K-1 (0055): the shipment of a kept late waybill, origin LATE_WAYBILL_ADOPTION, CREATED (Q9). The database checks it carries the adoption's facts. */
  abstract insertAdopted(tx: Tx, s: Omit<ShipmentRow, 'id' | 'resultId' | 'origin' | 'secondary' | 'status' | 'lastEventAt' | 'endUnconfirmedSince' | 'createdAt' | 'updatedAt'> & { tenantId: string; adoptionId: string; shippingAccountId: string }): Promise<string>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<ShipmentRow | undefined>;
  abstract forResult(tx: Tx, resultId: string): Promise<ShipmentRow | undefined>;
  abstract forOrder(tx: Tx, orderId: string): Promise<ShipmentRow[]>;
  abstract byWaybill(tx: Tx, carrierCode: string, waybill: string): Promise<ShipmentRow | undefined>;
  abstract list(tx: Tx, p: { statuses: ShipmentStatus[] | null; limit: number }): Promise<ShipmentRow[]>;
  /**
   * The parcels to ask the carrier about: those that have not ended, and those whose cancellation it has not confirmed, for `WATCHED_DAYS`.
   * None without tracking: such a parcel never ends here, so with time these would leave no room for the others.
   */
  abstract active(tx: Tx, limit: number): Promise<ShipmentRow[]>;
  /**
   * Waits for whoever has locked the order of a shipment (`FOR UPDATE`), and keeps others from doing so: they rely on the state of its parcel
   * (`OrderParcels`). A second update of a shipment in one transaction asks for the same lock, when PostgreSQL checks its foreign keys again;
   * so it is taken before the shipment, as everybody does who locks both.
   */
  abstract holdOrder(tx: Tx, id: string): Promise<void>;
  /** The carrier reported this state. It takes the place of an end that a person recorded. */
  abstract setStatus(tx: Tx, id: string, status: ShipmentStatus, lastEventAt: Date): Promise<void>;
  /** The carrier reported the state that the parcel has, which also confirms an end that a person recorded. */
  abstract touch(tx: Tx, id: string, lastEventAt: Date): Promise<void>;
  /** A person says that the parcel ended. `last_event_at` stays: only the carrier moves it, and a pickup with an earlier time must still count. */
  abstract recordEnd(tx: Tx, id: string, end: 'CANCELLED' | 'RETURNED', at: Date): Promise<void>;
  /** False when that carrier event was already stored (dedupe). */
  abstract insertEvent(tx: Tx, e: Omit<ShipmentEventRow, 'id' | 'receivedAt'> & { tenantId: string; shipmentId: string }): Promise<boolean>;
  abstract events(tx: Tx, shipmentId: string): Promise<ShipmentEventRow[]>;
  abstract mapStatus(tx: Tx, profile: string, raw: string): Promise<ShipmentStatus | null>;
  /** False when an exception with that dedupe key already exists for the shipment. */
  abstract openException(tx: Tx, e: { tenantId: string; shipmentId: string; kind: ExceptionKind; detail: Record<string, unknown>; dedupeKey: string }): Promise<boolean>;
  /**
   * O-07: the live carrier rows of an order that no live shipment covers (REQUESTING, SUCCEEDED without a shipment,
   * FAILED_RETRYABLE, UNKNOWN, MANUAL_RECONCILIATION, MANUAL_SUBMITTING), with the COD sent and the COD accepted.
   */
  abstract liveRowsWithoutShipment(tx: Tx, orderId: string): Promise<LiveCarrierRow[]>;
  /** False when an exception with that dedupe key already exists for the row. */
  abstract openResultException(tx: Tx, e: { tenantId: string; resultId: string; orderId: string; detail: Record<string, unknown>; dedupeKey: string }): Promise<boolean>;
  /** The orders of the tenant that have a live carrier row or a kept late waybill (ADR-016 K-6), by order id after `after` (the check after a policy activation, CNF-20). */
  abstract ordersWithLiveRows(tx: Tx, after: string | null, limit: number): Promise<string[]>;
  abstract exceptions(tx: Tx, p: { shipmentId?: string; status?: 'OPEN' | 'RESOLVED'; limit: number }): Promise<ShipmentExceptionRow[]>;
  abstract getException(tx: Tx, id: string, lock?: boolean): Promise<ShipmentExceptionRow | undefined>;
  abstract resolveException(tx: Tx, id: string, by: string, resolution: string): Promise<void>;
}
