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

export abstract class ResultImportRepository {
  abstract fileSeen(tx: Tx, versionId: string, sha256: string): Promise<boolean>;
  abstract insert(
    tx: Tx,
    p: { tenantId: string; versionId: string; carrierCode: string; filename: string; fileSha256: string; storageKey: string; uploadedBy: string; rows: Omit<ResultImportRow, 'id'>[] },
  ): Promise<string>;
  abstract get(tx: Tx, id: string): Promise<ResultImportView | undefined>;
  abstract ofVersion(tx: Tx, versionId: string): Promise<ResultImportView[]>;
}
