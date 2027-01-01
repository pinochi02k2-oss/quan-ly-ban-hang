import type { Tx } from '../../../shared/application/transaction';
import type { CarrierCapabilities, CarrierCode, CarrierCreateResult, CarrierLookupResult, CarrierOrderDraft, DraftIssue } from '../domain/carrier';
import type { NoLookup } from '../domain/lookup-schedule';

export interface RawTrackingEvent {
  carrierEventId: string;
  rawStatus: string;
  occurredAt: Date;
}

export interface ShippingAccountRow {
  id: string;
  carrierCode: CarrierCode;
  displayName: string;
  isSimulated: boolean;
  status: 'active' | 'disabled';
  pickupProvince: string;
  pickupWard: string;
  defaultService: string;
  createdAt: Date;
}

export interface Pickup {
  name: string;
  phone: string;
  addressLine: string;
  provinceCode: string;
  wardCode: string;
}

export type SimFaultKind = 'TIMEOUT_AFTER_CREATE' | 'TIMEOUT_BEFORE_CREATE' | 'HTTP_5XX' | 'REJECT' | 'MALFORMED' | 'COD_MISMATCH' | 'LOOKUP_UNAVAILABLE';

export abstract class ShippingAccountRepository {
  abstract insert(tx: Tx, p: { tenantId: string; carrierCode: CarrierCode; displayName: string; isSimulated: boolean; pickupEnc: string; pickupProvince: string; pickupWard: string; defaultService: string; createdBy: string }): Promise<string | undefined>;
  /** (insert: undefined when the shop already has an account of that carrier with that name) */
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<ShippingAccountRow | undefined>;
  abstract list(tx: Tx): Promise<ShippingAccountRow[]>;
  abstract disable(tx: Tx, id: string): Promise<void>;
  abstract readiness(tx: Tx, provider: string): Promise<string | undefined>;
  abstract queueFaults(tx: Tx, tenantId: string, accountId: string, kinds: SimFaultKind[]): Promise<void>;
  /** Simulator only: what the "carrier" will report for a waybill on the next poll. */
  abstract pushSimTracking(tx: Tx, tenantId: string, accountId: string, e: { waybill: string; rawStatus: string; occurredAt: Date }): Promise<void>;
}

/** Which account a carrier call is for. Adapters resolve credentials (real) or state (simulator) from it. */
export interface CarrierContext {
  tenantId: string;
  account: ShippingAccountRow;
}

/**
 * The carrier port (INTEGRATION_SPECIFICATION §3). `createOrder` may only be called by the submission
 * use case (an architecture rule enforces it, ORDER_APPROVAL §7 layer 4). Calls are made outside any
 * database transaction: the caller records its intent first ("write before call").
 */
export abstract class CarrierAdapter {
  abstract readonly carrier: CarrierCode;
  abstract readonly simulated: boolean;
  abstract readonly capabilities: CarrierCapabilities;
  /** Which raw status vocabulary this adapter speaks (carrier_status_mappings.profile). */
  abstract readonly statusProfile: string;
  abstract validate(draft: CarrierOrderDraft): DraftIssue[];
  abstract createOrder(ctx: CarrierContext, draft: CarrierOrderDraft): Promise<CarrierCreateResult>;
  abstract findByClientCode(ctx: CarrierContext, clientOrderCode: string): Promise<CarrierLookupResult>;
  /** Polling: every tracking event the carrier reports for a waybill (FR-TRK-1). */
  abstract trackingEvents(ctx: CarrierContext, waybill: string): Promise<{ kind: 'OK'; events: RawTrackingEvent[] } | { kind: 'UNAVAILABLE' }>;
  /**
   * Shipper follow-up through the carrier's own channel (only when `capabilities.followUp`). Unlike
   * createOrder it is called inside the follow-up's locked transaction: holding that lock is what guarantees
   * no request goes out after a stop (FUP-03). A failure rolls the attempt back; it is retried next tick.
   */
  abstract requestFollowUp(ctx: CarrierContext, p: { waybill: string; message: string }): Promise<{ kind: 'SENT' } | { kind: 'UNAVAILABLE' }>;
}

/** MANUAL_SUBMITTING (11.B.6a): a File B placeholder, live, left only for SUCCEEDED (by the import or a resolution). */
export type ResultStatus = 'REQUESTING' | 'SUCCEEDED' | 'FAILED_RETRYABLE' | 'FAILED_FINAL' | 'UNKNOWN_NEEDS_RECONCILIATION' | 'MANUAL_RECONCILIATION' | 'MANUAL_SUBMITTING';

export interface CarrierResultRow {
  id: string;
  approvalItemId: string;
  decisionId: string;
  versionId: string;
  exportItemId: string;
  orderId: string;
  /** Null for a MANUAL_IMPORT (the carrier was used through its portal, not an account here). */
  shippingAccountId: string | null;
  carrierCode: string;
  source: 'API' | 'MANUAL_IMPORT';
  isSimulated: boolean;
  clientOrderCode: string;
  status: ResultStatus;
  codSent: string;
  codAccepted: string | null;
  waybill: string | null;
  lastErrorCode: string | null;
  exceptionCode: string | null;
  attempts: number;
  leaseActive: boolean;
  /** R-12: the first uncertain outcome of any attempt; never cleared (0046). */
  uncertainAt: Date | null;
  /** R-12: a verified ABSENT (E-1 … E-5); set once, never moved (0046, founder decision 11.B.8 Q4). */
  absenceVerifiedAt: Date | null;
  /** The carrier said it holds our code (DUPLICATE_CLIENT_ORDER_CODE); a later ABSENT contradicts it (0048). */
  duplicateCodeSeenAt: Date | null;
  /** 11.B.8b: the latest send, the lookups since it, the next scheduled lookup (0049). */
  lastSentAt: Date | null;
  lookupsSinceSend: number;
  nextLookupAt: Date | null;
  /** 11.B.8b: the claim of a lookup run; its value is the run's token (claimDueLookups). */
  lookupLeaseUntil: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** The submission record (INTEGRATION §3 step 2), written before the carrier call. */
/**
 * ADR-016 D2.2/D2.3: the order already has a live carrier submission (another row that is not FAILED_FINAL), so the
 * database refused this one (index carrier_batch_results_one_live_per_order). The PostgreSQL transaction that tried
 * the insert is aborted: whatever it wrote is gone (R-16).
 */
/**
 * An outcome written on a carrier row. `at` is the application's clock: it stamps the R-12 markers set here
 * (`uncertain`, `absenceVerified`, `duplicateSeen`, each only if not set yet). `lookup` counts one more lookup since
 * the latest send; `nextLookupAt` is the schedule of an UNKNOWN row (null otherwise). The lookup lease is released.
 */
export interface RecordOutcome {
  status: ResultStatus;
  at: Date;
  waybill?: string;
  codAccepted?: string;
  errorCode?: string | null;
  exceptionCode?: string | null;
  uncertain?: boolean;
  absenceVerified?: boolean;
  duplicateSeen?: boolean;
  lookup?: boolean;
  nextLookupAt?: Date | null;
}

export class OrderAlreadySubmittedError extends Error {
  constructor(readonly orderId: string) {
    super('ORDER_ALREADY_SUBMITTED');
    this.name = 'OrderAlreadySubmittedError';
  }
}

/** The database refused a carrier row because the hold of its order is OPEN (migration 0052, HD-3). */
export class OrderHoldOpenError extends Error {
  constructor(readonly orderId: string) {
    super('ORDER_HOLD_OPEN');
    this.name = 'OrderHoldOpenError';
  }
}

/** The database refused a carrier row because a request to change the order is open (migration 0065, 11.E-B8). */
export class ChangeRequestOpenError extends Error {
  constructor(readonly orderId: string) {
    super('CHANGE_REQUEST_OPEN');
    this.name = 'ChangeRequestOpenError';
  }
}

/** A late waybill that was kept (ADR-016 K-1), as the parcel of its order. */
export interface KeptWaybill {
  id: string;
  exportItemId: string;
  carrierCode: string;
  waybill: string;
  codSent: string;
}

export abstract class CarrierResultRepository {
  abstract forExportItem(tx: Tx, exportItemId: string, lock?: boolean): Promise<CarrierResultRow | undefined>;
  /** The order's live submission (not FAILED_FINAL, either source), if any; there is at most one (0041). `exceptExportItemId`: only that of another export item (ADR-016 D2.1). */
  abstract liveForOrder(tx: Tx, orderId: string, exceptExportItemId?: string): Promise<CarrierResultRow | undefined>;
  /** ADR-016 K-2 (0055): the order's adoption of a late waybill, if any. An adopted order is carrier-locked, whatever version is rebuilt. */
  abstract adoptionOfOrder(tx: Tx, orderId: string): Promise<KeptWaybill | undefined>;
  /** 11.E-B8: the open request to change this order, if any. The caller holds the lock of the order, and so does whoever opens or ends one. */
  abstract openChangeRequest(tx: Tx, orderId: string): Promise<{ id: string } | undefined>;
  /** Every carrier row of the order, locked FOR UPDATE in id order (Round 27: after the order and the hold). */
  abstract forOrderLocked(tx: Tx, orderId: string): Promise<CarrierResultRow[]>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<CarrierResultRow | undefined>;
  /**
   * Status REQUESTING with a lease; the DB-4/DB-6 trigger checks the approval and the COD. Throws
   * OrderAlreadySubmittedError when the order already has a live row (the transaction is then aborted).
   */
  abstract insertRequesting(
    tx: Tx,
    r: Pick<CarrierResultRow, 'approvalItemId' | 'decisionId' | 'versionId' | 'exportItemId' | 'orderId' | 'clientOrderCode' | 'codSent'> & { shippingAccountId: string; carrierCode: CarrierCode; tenantId: string; isSimulated: boolean; createdBy: string | null },
  ): Promise<string>;
  /** EXCEL §7: a submission done through the carrier portal, recorded SUCCEEDED (the DB-4/DB-6 trigger checks it). Throws OrderAlreadySubmittedError as insertRequesting. */
  abstract insertImported(
    tx: Tx,
    r: Pick<CarrierResultRow, 'approvalItemId' | 'decisionId' | 'versionId' | 'exportItemId' | 'orderId' | 'carrierCode' | 'clientOrderCode' | 'codSent'> & { tenantId: string; waybill: string; codAccepted: string; exceptionCode: string | null; isSimulated: boolean; createdBy: string },
  ): Promise<string>;
  /**
   * A File B placeholder (11.B.6b, O-11): MANUAL_SUBMITTING, source MANUAL_IMPORT, no waybill, `uncertain_at` set now
   * (R-12), created by the acting user. The 0041 index refuses it when the order has a live row (OrderAlreadySubmittedError);
   * the 0046 trigger re-checks the starter.
   */
  abstract insertPlaceholder(
    tx: Tx,
    r: Pick<CarrierResultRow, 'approvalItemId' | 'decisionId' | 'versionId' | 'exportItemId' | 'orderId' | 'carrierCode' | 'clientOrderCode' | 'codSent'> & { tenantId: string; isSimulated: boolean; createdBy: string },
  ): Promise<string>;
  /** 11.B.7: the File B placeholders (MANUAL_SUBMITTING) of a version, locked FOR UPDATE in id order. */
  abstract placeholdersForVersion(tx: Tx, versionId: string): Promise<CarrierResultRow[]>;
  /**
   * 11.B.7 (OD-7): a placeholder → SUCCEEDED with its waybill, completed by `importId` (0047 checks the import is of
   * the same version and that only an import moves it). False when the row is no longer MANUAL_SUBMITTING.
   */
  abstract completePlaceholder(tx: Tx, id: string, r: { waybill: string; codAccepted: string; exceptionCode: string | null; importId: string }): Promise<boolean>;
  /** The waybill is on a carrier row of this carrier, or was adopted (K-2: an adopted waybill is never used by a carrier row). */
  abstract waybillInUse(tx: Tx, carrierCode: string, waybill: string): Promise<boolean>;
  /** FAILED_RETRYABLE → REQUESTING (attempt + 1, lease); the trigger re-checks DB-4/DB-6. */
  abstract restart(tx: Tx, id: string): Promise<void>;
  /** Takes the lease for a reconciliation lookup (REQUESTING after a crash, or UNKNOWN). */
  abstract lease(tx: Tx, id: string): Promise<void>;
  /** `uncertain`: set `uncertain_at` if it is not set yet (R-12); `absenceVerified`: set `absence_verified_at` likewise. */
  abstract record(tx: Tx, id: string, r: RecordOutcome): Promise<void>;
  /** R-12: a REQUESTING row whose lease expired is an uncertain outcome; marks it before its lookup. */
  abstract markUncertain(tx: Tx, id: string, at: Date): Promise<void>;
  /** 11.B.8b: a send is about to be made: its time, no lookup since, no scheduled lookup. */
  abstract markSent(tx: Tx, id: string, at: Date): Promise<void>;
  /** 11.B.8b: claims up to `limit` UNKNOWN rows due for a lookup at `now` (SKIP LOCKED + a lease until `leaseUntil`). */
  abstract claimDueLookups(tx: Tx, now: Date, leaseUntil: Date, limit: number): Promise<string[]>;
  /**
   * 11.B.9a (Q6): opens the reconciliation request of a row unless one is open already (at most one open per row);
   * `requestedBy` null = opened by the system when the row entered MANUAL_RECONCILIATION. Returns whether one was opened.
   */
  abstract openReconciliationRequest(tx: Tx, r: { tenantId: string; resultId: string; requestedBy: string | null; reason: string }): Promise<boolean>;
  /** 11.B.8b, 13.F: a claimed row that could not be looked up now: released, next lookup at `until`, `cause` as its last error. */
  abstract deferLookup(tx: Tx, id: string, d: { until: Date; cause: NoLookup; at: Date }): Promise<void>;
  abstract listForVersion(tx: Tx, versionId: string): Promise<CarrierResultRow[]>;
}

/** Picks the adapter for an account: the simulator for a simulated account; a real adapter only once verified. */
export abstract class CarrierAdapters {
  /** Undefined when no adapter is bound for that account (e.g. a real carrier before 8.7). */
  abstract for(account: ShippingAccountRow): CarrierAdapter | undefined;
}
