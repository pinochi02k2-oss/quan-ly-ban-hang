import type { Tx } from '../../../shared/application/transaction';
import type { CarrierTemplate, ExportContext } from '../domain/workbooks';

export type VersionStatus =
  | 'GENERATED'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'PARTIALLY_APPROVED'
  | 'REJECTED'
  | 'SUBMITTING'
  | 'SUBMITTED'
  | 'PARTIALLY_SUBMITTED'
  | 'STALE'
  | 'SUPERSEDED';

/** Versions that still describe what will (or may) ship: a change underneath makes them STALE. */
export const LIVE_STATUSES: readonly VersionStatus[] = ['GENERATED', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED'];

export interface BatchRow {
  id: string;
  livestreamId: string;
  runId: string;
  currentVersionId: string | null;
  createdAt: Date;
}

/** A batch with its livestream and current version, for the approval inbox (ORDER_APPROVAL §8). */
export interface BatchSummary extends BatchRow {
  livestreamTitle: string;
  versionNo: number | null;
  versionStatus: VersionStatus | null;
  orderCount: number | null;
}

export interface VersionRow {
  id: string;
  batchId: string;
  versionNo: number;
  status: VersionStatus;
  contentHash: string;
  calcVersion: string;
  orderCount: number;
  orderIds: string[];
  isSimulated: boolean;
  generatedBy: string | null;
  generatedAt: Date;
  /** R-13 (11.B.4): NULL until the first API dispatch or the File B start sets it, once; NULL while R-13 is off. */
  submissionChannel: 'API' | 'FILE_B' | null;
}

export interface StoredItem {
  id: string;
  position: number;
  orderId: string;
  orderVersion: number;
  orderRef: string;
  merchandiseTotal: string;
  verifiedDeposits: string;
  netVerifiedPaid: string;
  outstandingMerchandise: string;
  finalCod: string;
  paymentStatus: string;
  blocksSubmission: boolean;
  calcVersion: string;
  addressResult: 'VALID' | 'NEEDS_REVIEW' | 'INVALID';
  exceptionCodes: string[];
  reasonCodes: string[];
  rowEnc: string;
  itemHash: string;
}

/** What an order lacks before it can be sent. */
export type Missing = 'ADDRESS' | 'GOODS' | 'STOCK' | 'MONEY';

/** An order of an ended livestream that has no open version. With nothing missing it could be sent; one that lacks something has never been in a version. */
export interface WaitingOrder {
  livestreamId: string;
  livestreamTitle: string;
  endedAt: Date;
  /** The livestream was consolidated in the last hour, and the version of that run is not there yet. */
  inTheMaking: boolean;
  orderId: string;
  missing: Missing[];
}

export interface VersionEventRow {
  fromStatus: string | null;
  toStatus: string;
  reason: string;
  actorUserId: string | null;
  createdAt: Date;
}

export abstract class ExportRepository {
  /** Undefined when the run already has a batch (idempotent). */
  abstract createBatch(tx: Tx, p: { tenantId: string; livestreamId: string; runId: string }): Promise<string | undefined>;
  abstract batchForRun(tx: Tx, runId: string): Promise<BatchRow | undefined>;
  abstract getBatch(tx: Tx, id: string, lock?: boolean): Promise<BatchRow | undefined>;
  abstract listBatches(tx: Tx, livestreamId: string): Promise<BatchRow[]>;
  /** Newest first, optionally only batches whose current version has one of the statuses. */
  abstract batchInbox(tx: Tx, p: { statuses: VersionStatus[] | null; limit: number }): Promise<BatchSummary[]>;
  abstract setCurrentVersion(tx: Tx, batchId: string, versionId: string): Promise<void>;
  abstract nextVersionNo(tx: Tx, batchId: string): Promise<number>;
  abstract insertVersion(tx: Tx, v: Omit<VersionRow, 'id' | 'generatedAt' | 'status' | 'submissionChannel'> & { tenantId: string }): Promise<string>;
  abstract insertItems(tx: Tx, tenantId: string, versionId: string, items: Omit<StoredItem, 'id'>[]): Promise<void>;
  abstract getVersion(tx: Tx, id: string, lock?: boolean): Promise<VersionRow | undefined>;
  abstract versionsOf(tx: Tx, batchId: string): Promise<VersionRow[]>;
  abstract itemsOf(tx: Tx, versionId: string): Promise<StoredItem[]>;
  abstract getItem(tx: Tx, id: string): Promise<StoredItem | undefined>;
  abstract setStatus(tx: Tx, versionId: string, status: VersionStatus): Promise<void>;
  /** R-13: sets the channel once (NULL → value); the 0044 trigger refuses a change or a mixed version. */
  abstract setSubmissionChannel(tx: Tx, versionId: string, channel: 'API' | 'FILE_B'): Promise<void>;
  abstract versionHasResultsOfSource(tx: Tx, versionId: string, source: 'API' | 'MANUAL_IMPORT'): Promise<boolean>;
  /**
   * NR-5 (11.B.6b): the orders of a File B start, by id, FOR UPDATE until its commit (payment verification and ledger
   * writes lock the order row first). The policies come before them: `SubmissionGate.lockMoneyPolicies`.
   */
  abstract lockOrders(tx: Tx, orderIds: readonly string[]): Promise<void>;
  /**
   * R-10 S1 (11.B.10): the API submission holds its order FOR SHARE until the REQUESTING row is committed. Every order
   * writer (payment verification, order edit, statement import) takes FOR UPDATE, which conflicts with it, so none of
   * them slips in between the freshness check and the insert. Taken first, before the carrier-result row (Round 27 rank:
   * orders before carrier rows, as in the File B start).
   */
  abstract lockOrderShared(tx: Tx, orderId: string): Promise<void>;
  /** The opener of an order hold (12b): conflicts with the FOR SHARE every submission holds, so the two never interleave. */
  abstract lockOrderExclusive(tx: Tx, orderId: string): Promise<boolean>;
  abstract addEvent(tx: Tx, e: { tenantId: string; versionId: string; fromStatus: string | null; toStatus: string; reason: string; actorUserId: string | null }): Promise<void>;
  abstract eventsOf(tx: Tx, versionId: string): Promise<VersionEventRow[]>;
  /** Current versions in a live status, optionally only those of one livestream. */
  abstract liveCurrentVersions(tx: Tx, livestreamId?: string): Promise<(VersionRow & { livestreamId: string })[]>;
  abstract livestreamOfOrder(tx: Tx, orderId: string): Promise<string | null>;
  /**
   * ADR-016 D2.1/D2.3: which of these orders are carrier-locked, i.e. have a live carrier submission (any
   * carrier_batch_results row not FAILED_FINAL, either source)? Rows of `exceptVersionId` are not counted: a
   * version's own submissions never make its own items differ from what was frozen. An adoption of a late waybill
   * (ADR-016 K-2, 0055) always counts, whatever version is rebuilt.
   */
  abstract carrierLockedOrders(tx: Tx, orderIds: string[], exceptVersionId: string | null): Promise<Set<string>>;
  /** The orders of the last 60 days that wait for a next version, of all livestreams or of this one, the newest first. */
  abstract waitingOrders(tx: Tx, livestreamId?: string): Promise<WaitingOrder[]>;
  /**
   * Where a livestream stands: how many current versions it has, whether one of them is open (a change of an order renews it), how many
   * orders are approved in the open ones and not sent with another one (none in a version of which an order has changed since: it is about to
   * be renewed), whether a version was asked for and is not there yet, and whether this order, as it is now, is approved in one that is being
   * sent and has not had its turn.
   */
  abstract versionsNow(tx: Tx, livestreamId: string, orderId: string): Promise<{ ended: boolean; versions: number; open: boolean; approved: number; inTheMaking: boolean; beingSent: boolean }>;
  /** RLS-scoped existence check: another shop's livestream does not exist here. */
  abstract livestreamExists(tx: Tx, livestreamId: string): Promise<boolean>;
  abstract livestreamIsSimulated(tx: Tx, livestreamId: string): Promise<boolean>;

  // 7.5: files of a version.
  /** Shop name and livestream title/time for the header block. */
  abstract headerFacts(tx: Tx, livestreamId: string): Promise<Pick<ExportContext, 'shopName' | 'livestreamTitle' | 'livestreamStartedAt'>>;
  /** The latest version of every published carrier template. */
  abstract carrierTemplates(tx: Tx): Promise<CarrierTemplate[]>;
  abstract insertFile(tx: Tx, f: Omit<ExportFileRow, 'id' | 'generatedAt'> & { tenantId: string }): Promise<string>;
  abstract filesOf(tx: Tx, versionId: string): Promise<ExportFileRow[]>;
  abstract getFile(tx: Tx, id: string): Promise<ExportFileRow | undefined>;
}

export type ExportFileKind = 'SHOP_SUMMARY' | 'CARRIER_IMPORT';

export interface ExportFileRow {
  id: string;
  versionId: string;
  kind: ExportFileKind;
  carrierCode: string | null;
  templateId: string | null;
  templateVersion: number | null;
  storageKey: string;
  sha256: string;
  byteSize: number;
  rowCount: number;
  excludedCount: number;
  generatedAt: Date;
}

/**
 * Bytes of generated files under a tenant-prefixed key (EXCEL §5). Write-once: putting an existing key
 * is refused. The Pg adapter keeps bytes in `stored_files`; an object-store adapter can replace it.
 */
export abstract class FileStore {
  abstract put(tx: Tx, tenantId: string, key: string, bytes: Buffer): Promise<{ sha256: string; byteSize: number }>;
  abstract get(tx: Tx, key: string): Promise<Buffer | undefined>;
}
