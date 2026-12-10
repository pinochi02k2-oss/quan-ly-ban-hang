import type { Tx } from '../../../shared/application/transaction';

export type ImportOutcome = 'MATCHED' | 'UNKNOWN_ORDER_REF' | 'NOT_APPROVED' | 'ALREADY_SUBMITTED' | 'DUPLICATE_IN_FILE' | 'WAYBILL_IN_USE' | 'INVALID_ROW';

export interface ResultImportRow {
  id: string;
  lineNo: number;
  orderRef: string;
  waybill: string;
  codReported: string | null;
  outcome: ImportOutcome;
  detail: string | null;
  approvalItemId: string | null;
  resultId: string | null;
}

export interface ResultImportView {
  id: string;
  versionId: string;
  carrierCode: string;
  format: 'GENERIC_CSV';
  filename: string;
  fileSha256: string;
  rowCount: number;
  matchedCount: number;
  reviewCount: number;
  uploadedBy: string;
  createdAt: Date;
  rows: ResultImportRow[];
}

/**
 * The operator block of the transition import (ADR-016 §3.7 O-36, O-39, O-40, O-42; Phase 11 step 11.B.5). The shop's
 * authorizations are read under the shop's authorization lock, taken shared as the import's first statement, so a
 * concurrent grant, re-grant or revocation (which takes it exclusively by trigger) is serialised with the import.
 */
export abstract class ImportBlockRepository {
  abstract lockAuthorizationsShared(tx: Tx, tenantId: string): Promise<void>;
  /** An active, unexpired authorization of the shop that includes `shipments.dispatch` (a future `valid_from` counts, X-4). */
  abstract effectiveDispatchAuthorization(tx: Tx): Promise<boolean>;
  /** The user's active operator assignment in this shop, if any (matched by `users.id`, O-39). */
  abstract activeOperatorAssignment(tx: Tx, userId: string): Promise<string | undefined>;
}

export abstract class ResultImportRepository {
  abstract fileSeen(tx: Tx, versionId: string, sha256: string): Promise<boolean>;
  abstract insert(
    tx: Tx,
    p: { tenantId: string; versionId: string; carrierCode: string; filename: string; fileSha256: string; storageKey: string; uploadedBy: string; rows: Omit<ResultImportRow, 'id'>[] },
  ): Promise<string>;
  abstract get(tx: Tx, id: string): Promise<ResultImportView | undefined>;
  abstract ofVersion(tx: Tx, versionId: string): Promise<ResultImportView[]>;
}
