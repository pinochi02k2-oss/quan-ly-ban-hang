import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection } from '../../../../shared/interface/decorators';
import { cursorParam, encodeCursor } from '../../../../shared/interface/keyset-cursor';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ListAwaitingCarrierResults, ListOrderHolds } from '../../application/reconciliation-lists';
import { AWAITING_RECONCILIATION_STATUSES } from '../../application/resolution-ports';

const limit = z.coerce.number().int().min(1).max(100).default(50);
/** `true` / `false` as query strings; anything else is 400. */
const flag = z.enum(['true', 'false']).transform((v) => v === 'true');

const holdsQuery = z
  .object({
    state: z.enum(['OPEN', 'RESOLVED']).default('OPEN'),
    cursor: cursorParam.optional(),
    limit,
  })
  .strict();

const awaitingQuery = z
  .object({
    /** One status of the three; all three when absent. */
    status: z.enum(AWAITING_RECONCILIATION_STATUSES).optional(),
    carrierCode: z.enum(['GHN', 'GHTK']).optional(),
    hasOpenRequest: flag.optional(),
    awaitingIndependentResolver: flag.optional(),
    cursor: cursorParam.optional(),
    limit,
  })
  .strict();

/**
 * The two work lists of the reconciliation (Phase 11 follow-up): the order holds, and the carrier rows awaiting
 * reconciliation. Oldest first, keyset paginated: `nextCursor` is passed back as `cursor` and is null on the last page.
 */
@ApiTags('shipping')
@ApiProblems(400, 401, 403)
@Controller()
export class ReconciliationListsController {
  constructor(
    private readonly holds: ListOrderHolds,
    private readonly awaiting: ListAwaitingCarrierResults,
  ) {}

  /**
   * The holds of the shop in one state (default OPEN), oldest `openedAt` first (the opening of the current case):
   * `{items: [{holdId, orderId, state, caseNo, openedAt, resolvedAt, resolvedBy, eventsInCase, lastEventAt}], nextCursor}`.
   * No reason, event detail or evidence: `GET /orders/:id/hold` has them. Same permission as that route.
   */
  @Get('order-holds')
  @TenantCollection()
  @RequirePermission('shipments.reconciliation.read_evidence')
  async listHolds(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(holdsQuery, query);
    const page = await this.holds.execute(auth, { state: q.state, after: q.cursor ?? null, limit: q.limit });
    return {
      items: page.items.map((h) => ({ holdId: h.id, orderId: h.orderId, state: h.state, caseNo: h.caseNo, openedAt: h.openedAt, resolvedAt: h.resolvedAt, resolvedBy: h.resolvedBy, eventsInCase: h.eventsInCase, lastEventAt: h.lastEventAt })),
      nextCursor: encodeCursor(page.next),
    };
  }

  /**
   * The carrier rows awaiting reconciliation (UNKNOWN_NEEDS_RECONCILIATION, MANUAL_RECONCILIATION, MANUAL_SUBMITTING),
   * oldest `createdAt` first, filtered by `status`, `carrierCode`, `hasOpenRequest` and `awaitingIndependentResolver`:
   * `{items: [{resultId, orderId, batchId, versionId, carrierCode, source, status, clientOrderCode, isSimulated, createdAt,
   * uncertainAt, openRequest: {id, requestedBy, reason, createdAt} | null, awaitingIndependentResolver}], nextCursor}`.
   * `awaitingIndependentResolver` follows `GET /carrier-results/:id/resolution-status` (O-25). Same permission as that route.
   */
  @Get('carrier-results/awaiting-reconciliation')
  @TenantCollection()
  @RequirePermission('shipments.dispatch')
  async listAwaiting(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(awaitingQuery, query);
    const page = await this.awaiting.execute(auth, {
      statuses: q.status ? [q.status] : [...AWAITING_RECONCILIATION_STATUSES],
      carrierCode: q.carrierCode ?? null,
      hasOpenRequest: q.hasOpenRequest ?? null,
      awaitingIndependentResolver: q.awaitingIndependentResolver ?? null,
      after: q.cursor ?? null,
      limit: q.limit,
    });
    return {
      items: page.items.map((r) => ({
        resultId: r.id,
        orderId: r.orderId,
        batchId: r.batchId,
        versionId: r.versionId,
        carrierCode: r.carrierCode,
        source: r.source,
        status: r.status,
        clientOrderCode: r.clientOrderCode,
        isSimulated: r.isSimulated,
        createdAt: r.createdAt,
        uncertainAt: r.uncertainAt,
        openRequest: r.requestId ? { id: r.requestId, requestedBy: r.requestedBy, reason: r.requestReason, createdAt: r.requestCreatedAt } : null,
        awaitingIndependentResolver: r.awaitingIndependentResolver,
      })),
      nextCursor: encodeCursor(page.next),
    };
  }
}
