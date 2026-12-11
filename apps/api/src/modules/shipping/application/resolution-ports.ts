import type { Tx } from '../../../shared/application/transaction';

export interface ReconciliationRequestRow {
  id: string;
  resultId: string;
  requestedBy: string | null;
  reason: string;
  status: 'OPEN' | 'RESOLVED';
  createdAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  resolutionId: string | null;
}

/** What ResolveCarrierOutcome and the reconciliation requests read and write (11.B.9b, migration 0050). */
export abstract class ResolutionRepository {
  abstract getRequest(tx: Tx, id: string, lock?: boolean): Promise<ReconciliationRequestRow | undefined>;
  abstract openRequestOf(tx: Tx, resultId: string): Promise<ReconciliationRequestRow | undefined>;
  /** A request opened by a person, as themselves (the 0050 trigger checks it). */
  abstract insertRequest(tx: Tx, r: { tenantId: string; resultId: string; requestedBy: string; reason: string }): Promise<string>;
  /**
   * The separation of duties of 0050 (O-13, A-5), read before the write so the refusal is clear: null when `userId`
   * may resolve, else which rule refuses it.
   */
  abstract sodRefusal(tx: Tx, resultId: string, requestId: string, userId: string): Promise<'CREATOR' | 'REQUESTER' | 'DISPATCH_REQUESTER' | null>;
  /**
   * Is there a member, other than `exceptUserId` (null: anyone), who could resolve this case now: active member and
   * user, TOTP enrolled, the resolver role and a base role, no other carrier role, no active operator assignment, and
   * none of the persons the separation of duties excludes? (O-17, O-25; AWAITING_INDEPENDENT_RESOLVER when not.)
   */
  abstract anotherEligibleResolver(tx: Tx, resultId: string, requestId: string | null, exceptUserId: string | null): Promise<boolean>;
  abstract insertResolution(
    tx: Tx,
    r: { tenantId: string; resultId: string; requestId: string; outcome: 'FOUND' | 'CONFIRMED_ABSENT'; waybill: string | null; codAccepted: string | null; reason: string; storageKey: string; sha256: string; resolvedBy: string; step: number },
  ): Promise<string>;
  abstract closeRequest(tx: Tx, id: string, r: { resolvedBy: string; resolutionId: string }): Promise<void>;
  /** The row leaves MANUAL_RECONCILIATION or MANUAL_SUBMITTING with the resolution (the 0050 guard checks the match). */
  abstract applyResolution(
    tx: Tx,
    resultId: string,
    r: { resolutionId: string } & ({ outcome: 'FOUND'; waybill: string; codAccepted: string; exceptionCode: string | null } | { outcome: 'CONFIRMED_ABSENT'; at: Date }),
  ): Promise<boolean>;
}
