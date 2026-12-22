import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Money } from '../../../../shared/domain/money';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { GetFinancialSummary, ListOrderPayments, RecordPayment, RecordRefund, RejectPayment, VerifyPayment } from '../../application/use-cases';

/** Positive whole đồng as a decimal string (ADR-003). */
const amount = z.string().regex(/^[1-9]\d{0,14}$/, 'a positive whole-đồng decimal string, e.g. "200000"');
const method = z.enum(['BANK_TRANSFER', 'EWALLET', 'CASH', 'PLATFORM', 'CARRIER_COD_REMITTANCE', 'OTHER']);
const provider = z.string().regex(/^[A-Z0-9_]{2,32}$/).default('MANUAL');
const providerRef = z.string().trim().min(1).max(200).nullable().default(null);
const evidenceRef = z.string().trim().min(1).max(500);
/** Not in the future (5 minutes of clock skew allowed). */
const occurredAt = z.iso.datetime({ offset: true }).transform((s) => new Date(s)).refine((d) => d.getTime() <= Date.now() + 5 * 60_000, 'occurredAt is in the future');

const paymentBody = z.object({
  amount,
  method,
  purpose: z.enum(['DEPOSIT', 'BALANCE', 'FULL', 'OTHER']),
  provider,
  providerRef,
  occurredAt,
  evidenceRef: evidenceRef.nullable().default(null),
  note: z.string().max(1000).nullable().default(null),
});
const verifyBody = z.object({ evidenceRef, note: z.string().max(500).nullable().default(null) });
const rejectBody = z.object({ reason: z.string().trim().min(1).max(500) });
const refundBody = z.object({
  type: z.enum(['REFUND', 'REVERSAL']).default('REFUND'),
  amount,
  method,
  provider,
  providerRef,
  occurredAt,
  reason: z.string().trim().min(1).max(1000),
  evidenceRef: evidenceRef.nullable().default(null),
});

const examplePayment = { amount: '1', method: 'CASH', purpose: 'OTHER', occurredAt: '2026-01-01T00:00:00Z' };

@ApiTags('payments')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class PaymentsController {
  constructor(
    private readonly recordPayment: RecordPayment,
    private readonly verifyPayment: VerifyPayment,
    private readonly rejectPayment: RejectPayment,
    private readonly recordRefund: RecordRefund,
    private readonly listPayments: ListOrderPayments,
    private readonly financialSummary: GetFinancialSummary,
  ) {}

  /** Records a PENDING payment; it changes COD only after verification. 409 DUPLICATE_PROVIDER_REF (L-2). */
  @Post('orders/:id/payments')
  @Idempotent()
  @ApiZodBody(paymentBody)
  @TenantResource('order', { exampleBody: examplePayment, exampleHeaders: { 'Idempotency-Key': 'xt-probe-payment' } })
  @RequirePermission('payments.record')
  record(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(paymentBody, body);
    return this.recordPayment.execute(auth, id, { ...b, amount: Money.parse(b.amount) });
  }

  @Get('orders/:id/payments')
  @TenantResource('order')
  @RequirePermission('payments.read')
  async list(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.listPayments.execute(auth, id) };
  }

  /** The calculator's full output: amounts, payment status, reason codes, counted and ignored transactions. */
  @Get('orders/:id/financial-summary')
  @TenantResource('order')
  @RequirePermission('payments.read')
  summary(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.financialSummary.execute(auth, id);
  }

  /** VERIFIED + MANUALLY_CONFIRMED with evidence. 403 SEPARATION_OF_DUTIES for the person who recorded it. */
  @Post('payments/:id/verify')
  @HttpCode(200)
  @ApiZodBody(verifyBody)
  @TenantResource('payment', { exampleBody: { evidenceRef: 'x' } })
  @RequirePermission('payments.verify')
  verify(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.verifyPayment.execute(auth, id, parseInput(verifyBody, body));
  }

  /** REJECTED; the payment then counts for nothing. 403 SEPARATION_OF_DUTIES for the person who recorded it (ADR-016 D3). */
  @Post('payments/:id/reject')
  @HttpCode(200)
  @ApiZodBody(rejectBody)
  @TenantResource('payment', { exampleBody: { reason: 'x' } })
  @RequirePermission('payments.verify')
  reject(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.rejectPayment.execute(auth, id, parseInput(rejectBody, body).reason);
  }

  /** A refund/reversal of a counted payment; PENDING until verified by someone else. 409 REFUND_EXCEEDS_PAYMENT. */
  @Post('payments/:id/refunds')
  @Idempotent()
  @ApiZodBody(refundBody)
  @TenantResource('payment', { exampleBody: { amount: '1', method: 'CASH', occurredAt: '2026-01-01T00:00:00Z', reason: 'x' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-refund' } })
  @RequirePermission('payments.reverse')
  refund(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(refundBody, body);
    return this.recordRefund.execute(auth, id, { ...b, amount: Money.parse(b.amount) });
  }
}
