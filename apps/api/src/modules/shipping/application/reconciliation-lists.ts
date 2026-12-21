import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { forbidden } from '../../../shared/application/errors';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import { TransactionRunner } from '../../../shared/application/transaction';
import { OrderHoldRepository, type HoldListRow } from './order-hold-ports';
import { ResolutionRepository, type AwaitingQuery, type AwaitingResultRow } from './resolution-ports';

/**
 * The holds of the shop in one state, oldest first (Phase 11 follow-up: no list existed, a person had to know the order).
 * The permission is that of the order's hold route, `shipments.reconciliation.read_evidence`; the list carries no reason
 * text, no event detail and no evidence: those stay behind `GET /orders/:id/hold`. Read only, no lock, nothing audited (a
 * read of the list reveals no more than the counts of a case).
 */
@Injectable()
export class ListOrderHolds {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly holds: OrderHoldRepository,
  ) {}

  execute(auth: AuthContext, q: { state: 'OPEN' | 'RESOLVED'; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<HoldListRow>> {
    if (!auth.permissions.has('shipments.reconciliation.read_evidence')) throw forbidden();
    return this.tx.inTenant(auth, (t) => this.holds.listPage(t, q));
  }
}

/**
 * The carrier rows of the shop that await reconciliation (UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION,
 * MANUAL_SUBMITTING), oldest first, each with its open reconciliation request and `awaitingIndependentResolver` computed
 * by the same rule as `GET /carrier-results/:id/resolution-status` (O-25). The permission is that route's,
 * `shipments.dispatch`. Read only, no lock; unlike the single-row view it writes no log line (a list of many waiting rows
 * would flood it; the row's own view still logs).
 */
@Injectable()
export class ListAwaitingCarrierResults {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly resolutions: ResolutionRepository,
  ) {}

  execute(auth: AuthContext, q: AwaitingQuery): Promise<KeysetPage<AwaitingResultRow>> {
    if (!auth.permissions.has('shipments.dispatch')) throw forbidden();
    return this.tx.inTenant(auth, (t) => this.resolutions.awaitingPage(t, q));
  }
}
