import type { Tx } from '../../../shared/application/transaction';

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
  abstract setCurrentVersion(tx: Tx, batchId: string, versionId: string): Promise<void>;
  abstract nextVersionNo(tx: Tx, batchId: string): Promise<number>;
  abstract insertVersion(tx: Tx, v: Omit<VersionRow, 'id' | 'generatedAt' | 'status'> & { tenantId: string }): Promise<string>;
  abstract insertItems(tx: Tx, tenantId: string, versionId: string, items: Omit<StoredItem, 'id'>[]): Promise<void>;
  abstract getVersion(tx: Tx, id: string, lock?: boolean): Promise<VersionRow | undefined>;
  abstract versionsOf(tx: Tx, batchId: string): Promise<VersionRow[]>;
  abstract itemsOf(tx: Tx, versionId: string): Promise<StoredItem[]>;
  abstract setStatus(tx: Tx, versionId: string, status: VersionStatus): Promise<void>;
  abstract addEvent(tx: Tx, e: { tenantId: string; versionId: string; fromStatus: string | null; toStatus: string; reason: string; actorUserId: string | null }): Promise<void>;
  abstract eventsOf(tx: Tx, versionId: string): Promise<VersionEventRow[]>;
  /** Current versions in a live status, optionally only those of one livestream. */
  abstract liveCurrentVersions(tx: Tx, livestreamId?: string): Promise<(VersionRow & { livestreamId: string })[]>;
  abstract livestreamOfOrder(tx: Tx, orderId: string): Promise<string | null>;
  /** RLS-scoped existence check: another shop's livestream does not exist here. */
  abstract livestreamExists(tx: Tx, livestreamId: string): Promise<boolean>;
  abstract livestreamIsSimulated(tx: Tx, livestreamId: string): Promise<boolean>;
}
