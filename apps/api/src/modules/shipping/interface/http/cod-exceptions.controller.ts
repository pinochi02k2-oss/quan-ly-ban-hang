import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { evidenceBody, sendEvidence } from '../../../../shared/interface/evidence';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { cursorParam, encodeCursor } from '../../../../shared/interface/keyset-cursor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { CloseCodException, ListCodExceptions, ListPaymentReviewsAtCarrier, ReadCodEvidence } from '../../application/cod-exceptions';

const listQuery = z
  .object({
    status: z.enum(['OPEN', 'RESOLVED']).default('OPEN'),
    cursor: cursorParam.optional(),
    /** At most 50: the COD of every order on the page is computed. */
    limit: z.coerce.number().int().min(1).max(50).default(50),
  })
  .strict();

const closingBody = z
  .object({
    /** The COD of the order as the person saw it, whole đồng as a decimal string; null when it could not be computed. */
    liveCod: z.string().regex(/^\d{1,19}$/).nullable(),
    reason: z.string().trim().min(1).max(500),
    evidence: evidenceBody,
  })
  .strict();

/** Exceptions about the money of orders at a carrier (ADR-016 §3.2 N-2, OD-4; Phase 13, step 13.F). */
@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class CodExceptionsController {
  constructor(
    private readonly list: ListCodExceptions,
    private readonly reviews: ListPaymentReviewsAtCarrier,
    private readonly close: CloseCodException,
    private readonly readEvidence: ReadCodEvidence,
  ) {}

  /**
   * The exceptions about money of the shop in one state (default OPEN), oldest first, on carrier rows and on parcels: a COD that changed after
   * the order was sent, a carrier that accepted another COD, a difference in a remittance. An open one has the COD of the order as it is now.
   */
  @Get('cod-exceptions')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async exceptions(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(listQuery, query);
    const page = await this.list.execute(auth, { status: q.status, after: q.cursor ?? null, limit: q.limit });
    return { items: page.items, nextCursor: encodeCursor(page.next) };
  }

  /**
   * The orders at a carrier whose payments need review (PAYMENT_REVIEW_REQUIRED, REFUND_PENDING), read at this moment: `{items: [{orderId,
   * paymentStatus}], more}`. Their COD has not changed. This is no clearance to go on delivering.
   */
  @Get('cod-exceptions/payment-reviews')
  @TenantCollection()
  @RequirePermission('shipments.read')
  paymentReviews(@Auth() auth: AuthContext) {
    return this.reviews.execute(auth);
  }

  /**
   * Closes an open exception with a reason and a file, after a person has settled the COD with the carrier. It is opened again when the COD
   * changes after that. 409 COD_CHANGED (with the COD of now) / EXCEPTION_ALREADY_RESOLVED; 400 CONTACT_DATA_IN_NOTE / EVIDENCE_SIZE /
   * EVIDENCE_TYPE_MISMATCH.
   */
  @Post('cod-exceptions/:id/closing')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(closingBody)
  @TenantResource('cod_exception', {
    exampleBody: { liveCod: '0', reason: 'đã sửa COD trên cổng của hãng', evidence: { contentType: 'application/pdf', base64: 'JVBERi0=' } },
    exampleHeaders: { 'Idempotency-Key': 'xt-probe-cod-closing' },
  })
  @RequirePermission('shipments.dispatch')
  closing(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.close.execute(auth, id, parseInput(closingBody, body));
  }

  /** The file of a closing (attachment, `no-store`); every read is in the audit log. 404 for an exception without one. */
  @Get('cod-exceptions/:id/evidence')
  @TenantResource('cod_exception')
  @RequirePermission('shipments.dispatch')
  async evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const file = await this.readEvidence.execute(auth, id);
    return sendEvidence(res, file, `cod-${file.sha256.slice(0, 12)}`);
  }
}
