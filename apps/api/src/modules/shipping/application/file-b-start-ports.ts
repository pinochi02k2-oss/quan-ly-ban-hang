import type { Tx } from '../../../shared/application/transaction';

/**
 * A live carrier row (not FAILED_FINAL, either source) of one of the orders a File B start would cover (Q5), or an adoption of a
 * late waybill (ADR-016 K-2, 0055: `source` LATE_WAYBILL_ADOPTION, `status` ADOPTED, `resultId` the adoption's id).
 */
export interface LiveOrderRow {
  orderId: string;
  resultId: string;
  versionId: string;
  source: string;
  status: string;
}

/**
 * What the File B start (11.B.6b) reads about the starter and the shop beyond the export module: the tenant role lock
 * shared with grants and revocations (O-21), the starter's roles, the starter backstop of 0046, and whether anybody else
 * could start (O-41 `NO_ELIGIBLE_SUBMITTER`).
 */
export abstract class FileBStartRepository {
  /** O-21, Round 27 rank 3: the key `roles:<tenant>` that grants and revocations take exclusively, taken shared. */
  abstract lockRolesShared(tx: Tx, tenantId: string): Promise<void>;
  abstract rolesOf(tx: Tx, membershipId: string): Promise<string[]>;
  /** `file_b_starter_refusal()` of 0046 (O-41, O-43, O-45): the same predicate as the database backstop; null = none. */
  abstract starterRefusal(tx: Tx, tenantId: string, versionId: string, userId: string): Promise<string | null>;
  /**
   * Is there another member of the shop who could start this File B submission now: active member and user, TOTP
   * enrolled, the File B role and a base role, no other dedicated carrier role, no active operator assignment, and no
   * refusal by the starter backstop?
   */
  abstract anotherEligibleStarter(tx: Tx, tenantId: string, versionId: string, userId: string): Promise<boolean>;
  abstract liveRowsOfOrders(tx: Tx, orderIds: readonly string[]): Promise<LiveOrderRow[]>;
}
