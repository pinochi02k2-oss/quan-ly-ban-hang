import type { Tx } from '../../../shared/application/transaction';
import type { CodAcceptedSource, EvidenceGrade } from '../domain/late-waybill';

/** The adoption record of a kept late waybill (ADR-016 K-1; migration 0055). Append-only; one per order (K-4.7). */
export interface NewAdoption {
  tenantId: string;
  orderId: string;
  holdId: string;
  caseNo: number;
  resolvedEventId: string;
  sourceResultId: string;
  sourceAttempts: number;
  sourceLastSentAt: Date | null;
  sourceUncertainAt: Date | null;
  sourceAbsenceVerifiedAt: Date | null;
  versionId: string;
  exportItemId: string;
  shippingAccountId: string;
  carrierCode: string;
  waybill: string;
  /** Decimal strings of whole đồng (K-6): the snapshot of the source row and what the carrier accepted. */
  codSent: string;
  codAccepted: string;
  codAcceptedSource: CodAcceptedSource;
  liveFinalCod: string | null;
  paymentReviewRequired: boolean;
  codChangeAcknowledged: boolean;
  evidenceGrade: EvidenceGrade;
  evidenceStorageKey: string;
  evidenceSha256: string;
  attestedCancelled: { carrierCode: string; waybill: string }[];
  reason: string;
  resolvedBy: string;
  isSimulated: boolean;
}

/**
 * The database refused the adoption with one of the 0055 guard rules (K-3, K-4.x) or the one-per-order key. The use case answers it
 * as the matching refusal (409 or 403), never as a server error; the transaction is rolled back.
 */
export class AdoptionRefusedByDatabase extends Error {
  constructor(readonly rule: 'K-3' | 'K-4.1' | 'K-4.2' | 'K-4.3' | 'K-4.4' | 'K-4.5' | 'K-4.6' | 'K-4.7') {
    super(`ADOPTION_REFUSED_BY_DATABASE ${rule}`);
    this.name = 'AdoptionRefusedByDatabase';
  }
}

export abstract class LateWaybillRepository {
  /** K-4.3: was this waybill reported (the structured `reported` field of an OPENED, REOPENED or EVIDENCE_ADDED event) in this case? */
  abstract reportedInCase(tx: Tx, holdId: string, caseNo: number, w: { carrierCode: string; waybill: string }): Promise<boolean>;
  /** Writes the adoption; the database re-checks K-1 … K-4 and the separation of duties (0055). Throws AdoptionRefusedByDatabase for those rules. */
  abstract insert(tx: Tx, a: NewAdoption): Promise<string>;
}
