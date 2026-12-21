import type { Tx } from '../../../shared/application/transaction';

export type RemittanceOutcome = 'MATCHED' | 'SHORT' | 'OVER' | 'UNKNOWN_WAYBILL' | 'NOT_DELIVERED' | 'ALREADY_REMITTED' | 'DUPLICATE_IN_FILE' | 'INVALID_ROW' | 'NOT_PRIMARY';

export interface RemittanceLine {
  id: string;
  lineNo: number;
  waybill: string;
  shipmentId: string | null;
  expectedCod: string | null;
  collected: string | null;
  fee: string | null;
  difference: string | null;
  outcome: RemittanceOutcome;
  detail: string | null;
}

export interface RemittanceRun {
  id: string;
  carrierCode: string;
  format: 'GENERIC_CSV';
  filename: string;
  fileSha256: string;
  lineCount: number;
  matchedCount: number;
  differenceCount: number;
  reviewCount: number;
  totalCollected: string;
  totalFees: string;
  totalNet: string;
  uploadedBy: string;
  createdAt: Date;
}

export interface OutstandingCod {
  shipmentId: string;
  waybill: string;
  carrierCode: string;
  codAmount: string;
  deliveredAt: Date | null;
}

export abstract class RemittanceRepository {
  abstract fileSeen(tx: Tx, sha256: string): Promise<boolean>;
  abstract alreadyRemitted(tx: Tx, shipmentId: string): Promise<boolean>;
  abstract insert(tx: Tx, run: Omit<RemittanceRun, 'id' | 'createdAt' | 'format'> & { tenantId: string; storageKey: string; lines: Omit<RemittanceLine, 'id'>[] }): Promise<string>;
  abstract get(tx: Tx, id: string): Promise<(RemittanceRun & { lines: RemittanceLine[] }) | undefined>;
  abstract list(tx: Tx, limit: number): Promise<RemittanceRun[]>;
  /** MISSING: delivered shipments with COD to collect and no remittance yet. */
  abstract outstanding(tx: Tx, carrierCode: string | null, limit: number): Promise<OutstandingCod[]>;
}
