import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { OpenReconciliationRequest, ReadResolutionStatus, ResolveCarrierOutcome } from '../../application/resolution';

const requestBody = z.object({ reason: z.string().trim().min(1).max(500) }).strict();
const resolveBody = z
  .object({
    /** The open reconciliation request this answers. */
    requestId: z.uuid(),
    /** The step-up challenge issued for `carrier_outcome_resolve` on this carrier result (POST /step-up/challenges). */
    challengeId: z.uuid(),
    /** The TOTP code; checked on the server, never stored or logged. */
    code: z.string().regex(/^\d{6}$/),
    outcome: z.enum(['FOUND', 'CONFIRMED_ABSENT']),
    /** FOUND only: the carrier's waybill and the COD it accepted (decimal string, đồng). */
    waybill: z.string().trim().min(1).max(60).optional(),
    codAccepted: z.string().regex(/^(0|[1-9]\d{0,18})$/).optional(),
    reason: z.string().trim().min(1).max(500),
    /** The evidence (founder decision 11.B.9 Q5, 2 MB): PNG, JPEG or PDF, base64. */
    evidence: z.object({ contentType: z.enum(['image/png', 'image/jpeg', 'application/pdf']), base64: z.string().min(4).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).refine((s) => s.length % 4 === 0, 'base64 length') }).strict(),
  })
  .strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class ResolutionsController {
  constructor(
    private readonly open: OpenReconciliationRequest,
    private readonly resolve: ResolveCarrierOutcome,
    private readonly status: ReadResolutionStatus,
  ) {}

  /**
   * Opens a reconciliation request for a carrier row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING (ADR-016 O-13).
   * 409 RESULT_NOT_RESOLVABLE / REQUEST_ALREADY_OPEN; 403 OPERATOR_NOT_ALLOWED.
   */
  @Post('carrier-results/:id/reconciliation-requests')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(requestBody)
  @TenantResource('carrier_result', { exampleBody: { reason: 'không có trong file kết quả' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-recon-request' } })
  @RequirePermission('shipments.dispatch')
  request(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.open.execute(auth, id, parseInput(requestBody, body).reason);
  }

  /**
   * ResolveCarrierOutcome (ADR-016 §3.5 MR2): step-up TOTP, the resolver role, separation of duties; FOUND → SUCCEEDED,
   * CONFIRMED_ABSENT → FAILED_FINAL (API rows with a verified E-4 only). The permission `carrier.reconciliation.resolve`
   * is checked by the use case after the row is found (another shop's id is 404). 401 STEP_UP_REQUIRED; 403
   * RESOLVER_ROLE_MISSING / RESOLVER_NOT_ELIGIBLE / SEPARATION_OF_DUTIES / OPERATOR_NOT_ALLOWED; 409 ROLE_CONFLICT /
   * NO_ELIGIBLE_RESOLVER / RESULT_NOT_RESOLVABLE / REQUEST_NOT_OPEN / ABSENCE_EVIDENCE_INSUFFICIENT / WAYBILL_IN_USE;
   * 400 EVIDENCE_SIZE / EVIDENCE_TYPE_MISMATCH / FOUND_NEEDS_WAYBILL_AND_COD / ABSENT_HAS_NO_WAYBILL.
   */
  @Post('carrier-results/:id/resolution')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(resolveBody)
  @TenantResource('carrier_result', {
    exampleBody: { requestId: '00000000-0000-4000-8000-000000000000', challengeId: '00000000-0000-4000-8000-000000000000', code: '000000', outcome: 'CONFIRMED_ABSENT', reason: 'x', evidence: { contentType: 'application/pdf', base64: 'JVBERi0=' } },
    exampleHeaders: { 'Idempotency-Key': 'xt-probe-resolution' },
  })
  resolution(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.resolve.execute(auth, id, parseInput(resolveBody, body));
  }

  /**
   * The state of a manual row's resolution (ONE-30, O-25): its status, the open reconciliation request, and
   * `awaitingIndependentResolver` (true when nobody could resolve it now). `shipments.dispatch` is checked after the row
   * is found (another shop's id is 404). No evidence and no storage key are returned.
   */
  @Get('carrier-results/:id/resolution-status')
  @TenantResource('carrier_result')
  resolutionStatus(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.status.execute(auth, id);
  }
}
