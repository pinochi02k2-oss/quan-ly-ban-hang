import type { Tx } from '../../../shared/application/transaction';
import type { EventOutcome, ShipmentStatus } from '../domain/tracking';

export interface ShipmentRow {
  id: string;
  resultId: string;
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

export type ExceptionKind = 'INVALID_TRANSITION' | 'UNKNOWN_CARRIER_STATUS' | 'CARRIER_COD_MISMATCH' | 'POST_SUBMISSION_FINANCIAL_CHANGE' | 'COD_REMITTANCE_DIFFERENCE';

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
  abstract insert(tx: Tx, s: Omit<ShipmentRow, 'id' | 'status' | 'lastEventAt' | 'createdAt' | 'updatedAt'> & { tenantId: string }): Promise<string | undefined>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<ShipmentRow | undefined>;
  abstract forResult(tx: Tx, resultId: string): Promise<ShipmentRow | undefined>;
  abstract forOrder(tx: Tx, orderId: string): Promise<ShipmentRow[]>;
  abstract byWaybill(tx: Tx, carrierCode: string, waybill: string): Promise<ShipmentRow | undefined>;
  abstract list(tx: Tx, p: { statuses: ShipmentStatus[] | null; limit: number }): Promise<ShipmentRow[]>;
  abstract active(tx: Tx, limit: number): Promise<ShipmentRow[]>;
  abstract setStatus(tx: Tx, id: string, status: ShipmentStatus, lastEventAt: Date): Promise<void>;
  abstract touch(tx: Tx, id: string, lastEventAt: Date): Promise<void>;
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
  /** The orders of the tenant that have a live carrier row, by order id after `after` (the check after a policy activation, CNF-20). */
  abstract ordersWithLiveRows(tx: Tx, after: string | null, limit: number): Promise<string[]>;
  abstract exceptions(tx: Tx, p: { shipmentId?: string; status?: 'OPEN' | 'RESOLVED'; limit: number }): Promise<ShipmentExceptionRow[]>;
  abstract getException(tx: Tx, id: string, lock?: boolean): Promise<ShipmentExceptionRow | undefined>;
  abstract resolveException(tx: Tx, id: string, by: string, resolution: string): Promise<void>;
}
