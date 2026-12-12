import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ReportLateSuccess } from '../../application/report-late-success';

const reportBody = z
  .object({
    carrierCode: z.string().trim().min(1).max(30),
    waybill: z.string().trim().min(1).max(60),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404)
@Controller()
export class OrderHoldsController {
  constructor(private readonly report: ReportLateSuccess) {}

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
}
