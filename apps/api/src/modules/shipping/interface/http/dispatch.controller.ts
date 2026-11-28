import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { DispatchVersion, ReadSubmissions } from '../../application/dispatch';

const dispatchBody = z.object({ shippingAccountId: z.uuid() }).strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class DispatchController {
  constructor(
    private readonly dispatch: DispatchVersion,
    private readonly read: ReadSubmissions,
  ) {}

  /**
   * Submits every approved item of this version to the carrier of the shipping account (one queued job per
   * item). 409 VERSION_NOT_CURRENT / NOT_APPROVED / APPROVAL_INVALIDATED / VERSION_NOT_DISPATCHABLE /
   * SHIPPING_ACCOUNT_UNAVAILABLE / SIMULATED_DATA_TO_REAL_CARRIER.
   */
  @Post('export-versions/:id/dispatch')
  @HttpCode(202)
  @Idempotent()
  @ApiZodBody(dispatchBody)
  @TenantResource('export_version', { exampleBody: { shippingAccountId: '00000000-0000-4000-8000-000000000000' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-dispatch' } })
  @RequirePermission('shipments.dispatch')
  start(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.dispatch.initial(auth, id, parseInput(dispatchBody, body).shippingAccountId);
  }

  /** Retries only the items whose submission failed retryably or is unresolved (APR-06). 409 NOTHING_TO_DISPATCH. */
  @Post('export-versions/:id/dispatch/retry-failed')
  @HttpCode(202)
  @Idempotent()
  @TenantResource('export_version', { exampleHeaders: { 'Idempotency-Key': 'xt-probe-retry' } })
  @RequirePermission('shipments.dispatch')
  retry(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.dispatch.retryFailed(auth, id);
  }

  /** Dispatch rounds with their items, and the submission record (status, waybill, COD sent / accepted) per item. */
  @Get('export-versions/:id/submissions')
  @TenantResource('export_version')
  @RequirePermission('shipments.read')
  submissions(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.execute(auth, id);
  }
}
