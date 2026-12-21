import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { HOLD_DECISIONS } from '../../domain/hold-resolution';
import { ReadHoldEvidence, ReadOrderHold, ResolveHold } from '../../application/hold-resolution';
import { ReportLateSuccess } from '../../application/report-late-success';
import { AdoptLateWaybill } from '../../application/adopt-late-waybill';

const reportBody = z
  .object({
    carrierCode: z.string().trim().min(1).max(30),
    waybill: z.string().trim().min(1).max(60),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

const resolveBody = z
  .object({
    /** The step-up challenge issued for `shipment_hold_resolve` on this order (POST /step-up/challenges, targetType `order`). */
    challengeId: z.uuid(),
    /** The TOTP code; checked on the server, never stored or logged. */
    code: z.string().regex(/^\d{6}$/),
    decision: z.enum(HOLD_DECISIONS),
    reason: z.string().trim().min(1).max(500),
    /** The evidence (2 MB, as for the outcome resolution): PNG, JPEG or PDF, base64. */
    evidence: z.object({ contentType: z.enum(['image/png', 'image/jpeg', 'application/pdf']), base64: z.string().min(4).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).refine((s) => s.length % 4 === 0, 'base64 length') }).strict(),
  })
  .strict();

const waybillRef = z.object({ carrierCode: z.enum(['GHN', 'GHTK']), waybill: z.string().trim().min(1).max(60) }).strict();

const keepBody = z
  .object({
    /** The step-up challenge issued for `shipment_hold_resolve` on this order (the same protected action as the hold resolution, K-3). */
    challengeId: z.uuid(),
    code: z.string().regex(/^\d{6}$/),
    /** The FAILED_FINAL carrier row the late waybill was created for. */
    sourceResultId: z.uuid(),
    carrierCode: z.enum(['GHN', 'GHTK']),
    waybill: z.string().trim().min(1).max(60),
    reason: z.string().trim().min(1).max(500),
    evidence: z.object({ contentType: z.enum(['image/png', 'image/jpeg', 'application/pdf']), base64: z.string().min(4).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).refine((s) => s.length % 4 === 0, 'base64 length') }).strict(),
    /** The COD the carrier shows it accepted, a decimal string of whole đồng; used only without a carrier lookup and marked unverified (K-6). */
    codAccepted: z.string().regex(/^\d{1,19}$/).optional(),
    /** Every other waybill of the order, attested cancelled at the carrier (K-4.4); an attestation, not a carrier-confirmed cancellation. */
    attestedCancelled: z.array(waybillRef).max(20).default([]),
    /** Acknowledges a live COD that differs from the snapshot, cannot be computed, or meets PAYMENT_REVIEW_REQUIRED (K-6). */
    acknowledgeCodChange: z.boolean().default(false),
  })
  .strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class OrderHoldsController {
  constructor(
    private readonly report: ReportLateSuccess,
    private readonly resolve: ResolveHold,
    private readonly keep: AdoptLateWaybill,
    private readonly read: ReadOrderHold,
    private readonly readEvidence: ReadHoldEvidence,
  ) {}

  /**
   * Reports a carrier waybill created for an order LSC had already submitted (ADR-016 amendment of 2026-12-12, H-1). Opens the order hold: the
   * order can no longer be submitted, retried, imported or File-B-started until the hold is resolved by another person.
   * A second report of an open hold adds evidence to the same case. 403 without the permission; 404 for another shop's
   * order. The response lists live carrier rows found at that moment (an unsettled one is a duplicate risk).
   */
  @Post('orders/:id/hold-reports')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(reportBody)
  @TenantResource('order', { exampleBody: { carrierCode: 'GHN', waybill: 'GHN-LATE-1', reason: 'khách báo có hai vận đơn' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-hold-report' } })
  @RequirePermission('shipments.reconciliation.report_late_success')
  reportLateSuccess(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.report.execute(auth, id, parseInput(reportBody, body));
  }

  /**
   * ResolveHold (ADR-016 amendment of 2026-12-12, H-3, H-6): releases an OPEN hold. Step-up TOTP bound to the order, the role
   * `carrier_reconciliation_resolver`, separation of duties (nobody who created, requested or dispatched a carrier row of the
   * order, and nobody who reported or added evidence to this case). The permission `shipments.reconciliation.resolve` is checked
   * by the use case after the order is found (another shop's id is 404). 401 STEP_UP_REQUIRED; 403 RESOLVER_ROLE_MISSING /
   * RESOLVER_NOT_ELIGIBLE / SEPARATION_OF_DUTIES / OPERATOR_NOT_ALLOWED; 409 ROLE_CONFLICT / NO_ELIGIBLE_RESOLVER / HOLD_NOT_OPEN;
   * 400 EVIDENCE_SIZE / EVIDENCE_TYPE_MISMATCH.
   */
  @Post('orders/:id/hold-resolution')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(resolveBody)
  @TenantResource('order', {
    exampleBody: { challengeId: '00000000-0000-4000-8000-000000000000', code: '000000', decision: 'NO_DUPLICATE', reason: 'x', evidence: { contentType: 'application/pdf', base64: 'JVBERi0=' } },
    exampleHeaders: { 'Idempotency-Key': 'xt-probe-hold-resolution' },
  })
  resolution(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.resolve.execute(auth, id, parseInput(resolveBody, body));
  }

  /**
   * AdoptLateWaybill (ADR-016 amendment of 2026-12-21, K-1 … K-8): resolves an OPEN hold by keeping the late waybill W1 the carrier
   * created for a FAILED_FINAL row. No carrier row is created or changed; an adoption record and a shipment whose origin is that
   * adoption (CREATED) are written with the RESOLVED event `KEEP_LATE_WAYBILL`; the order stays carrier-locked for ever (K-2). Same
   * step-up, role and separation of duties as the hold resolution (K-3); `shipments.reconciliation.resolve` is checked by the use case
   * after the order is found. 401 STEP_UP_REQUIRED; 403 RESOLVER_ROLE_MISSING / RESOLVER_NOT_ELIGIBLE / SEPARATION_OF_DUTIES /
   * OPERATOR_NOT_ALLOWED; 409 HOLD_NOT_OPEN / ROLE_CONFLICT / NO_ELIGIBLE_RESOLVER / ADOPTION_EXISTS / SOURCE_NOT_ADOPTABLE /
   * SOURCE_NEVER_SENT / LATE_WAYBILL_MISMATCH / WAYBILL_NOT_REPORTED / WAYBILL_IN_USE / OTHER_ROW_UNSETTLED / OTHER_WAYBILL_NOT_ATTESTED /
   * SHIPMENT_PENDING / OTHER_PARCEL_MOVING / COD_CHANGED_SINCE_SUBMISSION; 400 EVIDENCE_SIZE / EVIDENCE_TYPE_MISMATCH.
   */
  @Post('orders/:id/hold-resolution/keep-late-waybill')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(keepBody)
  @TenantResource('order', {
    exampleBody: {
      challengeId: '00000000-0000-4000-8000-000000000000',
      code: '000000',
      sourceResultId: '00000000-0000-4000-8000-000000000001',
      carrierCode: 'GHN',
      waybill: 'GHN-LATE-1',
      reason: 'x',
      evidence: { contentType: 'application/pdf', base64: 'JVBERi0=' },
    },
    exampleHeaders: { 'Idempotency-Key': 'xt-probe-keep-late-waybill' },
  })
  keepLateWaybill(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.keep.execute(auth, id, parseInput(keepBody, body));
  }

  /** The hold of the order and its events (who reported what, the carrier rows in flight, the decision). `shipments.reconciliation.read_evidence` is checked by the use case after the order is found. 404 without a hold. */
  @Get('orders/:id/hold')
  @TenantResource('order')
  hold(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.execute(auth, id);
  }

  /** The stored evidence file of one event of the hold (attachment, `no-store`); `read_evidence`, every read audited. 404 for an event without a file. */
  @Get('orders/:id/hold/events/:eventId/evidence')
  @TenantResource('order')
  async evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('eventId', ParseUUIDPipe) eventId: string, @Res({ passthrough: true }) res: Response) {
    const f = await this.readEvidence.execute(auth, id, eventId);
    res.setHeader('X-Content-SHA256', f.sha256);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(f.bytes, { type: f.contentType, disposition: `attachment; filename="${f.filename}"`, length: f.bytes.length });
  }
}
