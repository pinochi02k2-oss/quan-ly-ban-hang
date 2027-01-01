import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Res, type StreamableFile } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { evidenceBody, sendEvidence } from '../../../../shared/interface/evidence';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { FinishCancellation, ReadCancellationEvidence, RecordCancellationOutcome, RequestCancellation } from '../../application/cancellation-use-cases';
import { CANCELLATION_FAILURES, PARCEL_ENDS, type CancellationOutcome } from '../../domain/cancellation';

const askBody = z.object({ /** The `version` of the order that the person saw. */ orderVersion: z.number().int().min(1), reason: z.string().trim().min(3).max(500) }).strict();
const outcomeBody = z
  .object({
    outcome: z.enum(['SUCCEEDED', 'FAILED', 'UNKNOWN']),
    /** With SUCCEEDED, and only then. */
    parcelEnd: z.enum(PARCEL_ENDS).nullable().default(null),
    /** With `parcelEnd` CANCELLED: the person states that the portal of the carrier shows no pickup. */
    noPickupOnPortal: z.literal(true).optional(),
    /** With FAILED, and only then. */
    reason: z.enum(CANCELLATION_FAILURES).nullable().default(null),
    note: z.string().trim().min(1).max(500).nullable().default(null),
    evidence: evidenceBody.nullable().default(null),
  })
  .strict()
  .refine((o) => (o.parcelEnd !== null) === (o.outcome === 'SUCCEEDED'), { message: 'a success says how the parcel ended, and nothing else does', path: ['parcelEnd'] })
  .refine((o) => (o.noPickupOnPortal === true) === (o.parcelEnd === 'CANCELLED'), { message: 'needed for a cancelled parcel, and only for one', path: ['noPickupOnPortal'] })
  .refine((o) => (o.reason !== null) === (o.outcome === 'FAILED'), { message: 'a failure has a reason, and nothing else has', path: ['reason'] })
  .refine((o) => o.evidence !== null || (o.outcome !== 'SUCCEEDED' && o.reason !== 'AFTER_PICKUP'), { message: 'a file has to show it', path: ['evidence'] });

const said = (o: z.output<typeof outcomeBody>): CancellationOutcome => {
  if (o.outcome === 'SUCCEEDED') return { outcome: o.outcome, parcelEnd: o.parcelEnd! };
  return o.outcome === 'FAILED' ? { outcome: o.outcome, reason: o.reason! } : { outcome: o.outcome };
};

/**
 * Cancelling an order that a carrier has (ADR-016 §3.3 and §3.10). It is a request like one for a change: the same lists, decision and
 * withdrawal. No carrier is called: a person cancels the parcel on the portal of the carrier and writes down here what came of it. Every
 * write answers without personal data.
 */
@ApiTags('order-changes')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class OrderCancellationsController {
  constructor(
    private readonly requestCancellation: RequestCancellation,
    private readonly recordOutcome: RecordCancellationOutcome,
    private readonly finishCancellation: FinishCancellation,
    private readonly readEvidence: ReadCancellationEvidence,
  ) {}

  /**
   * Asks for the cancellation of an order that a carrier has; nothing changes yet, but no refund of the order can be recorded or verified
   * from now on (REFUND_BLOCKED_BY_CANCELLATION there). 409 ORDER_NOT_LOCKED (cancel the order itself), ORDER_CANCELLED, ORDER_HOLD_OPEN,
   * CARRIER_OUTCOME_UNKNOWN, CHANGE_REQUEST_OPEN, SHIPMENT_NOT_READY (try again in a moment), CANCEL_NOT_POSSIBLE_AFTER_PICKUP; 412
   * VERSION_CONFLICT when the order is not the one that `orderVersion` names.
   */
  @Post('orders/:id/cancellation-requests')
  @Idempotent()
  @ApiZodBody(askBody)
  @ApiProblems(400, 401, 403, 404, 409, 412)
  @TenantResource('order', { exampleBody: { orderVersion: 1, reason: 'khách không mua nữa' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-cancel' } })
  @RequirePermission('orders.manage')
  ask(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.requestCancellation.execute(auth, id, parseInput(askBody, body));
  }

  /**
   * What came of an approved cancellation at the carrier. SUCCEEDED ends the parcel: `parcelEnd` CANCELLED, or RETURNED for a parcel that
   * LSC does not track. FAILED ends the request, also with NOT_CARRIED_OUT (nobody cancelled it) or MONEY_KEPT (the parcel has ended, but
   * the shop keeps the money, so the order stays). UNKNOWN changes nothing. SUCCEEDED and AFTER_PICKUP need a file. 409
   * NOT_A_CANCELLATION, CANCELLATION_NOT_APPROVED, CANCEL_NOT_POSSIBLE_AFTER_PICKUP, NOTHING_ON_PORTAL (the parcel has ended),
   * SHIPMENT_NOT_READY, PARCEL_IS_TRACKED, PARCEL_NOT_ENDED, NO_MONEY_HELD.
   */
  @Post('order-change-requests/:id/cancellation-outcomes')
  @HttpCode(200)
  @Idempotent()
  @ApiZodBody(outcomeBody)
  @TenantResource('order_change_request', { exampleBody: { outcome: 'UNKNOWN' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-cancel-outcome' } })
  @RequirePermission('orders.manage')
  record(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const o = parseInput(outcomeBody, body);
    return this.recordOutcome.execute(auth, id, { said: said(o), note: o.note, evidence: o.evidence });
  }

  /**
   * Cancels the order now if nothing stands in the way any more. LSC does that by itself after every step that a cancellation waits for;
   * `waitsFor` in the answer says what is missing. 409 NOT_A_CANCELLATION.
   */
  @Post('order-change-requests/:id/finish')
  @HttpCode(200)
  @TenantResource('order_change_request')
  @RequirePermission('orders.manage')
  finish(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.finishCancellation.execute(auth, id);
  }

  /** The file behind an outcome, as an attachment with its digest in `X-Content-SHA256`. Every read is in the audit log. */
  @Get('order-change-requests/:id/outcomes/:outcomeId/evidence')
  @TenantResource('order_change_request')
  @RequirePermission('orders.read')
  async evidence(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Param('outcomeId', ParseUUIDPipe) outcomeId: string, @Res({ passthrough: true }) res: Response): Promise<StreamableFile> {
    return sendEvidence(res, await this.readEvidence.execute(auth, id, outcomeId), `cancellation-${outcomeId}`);
  }
}
