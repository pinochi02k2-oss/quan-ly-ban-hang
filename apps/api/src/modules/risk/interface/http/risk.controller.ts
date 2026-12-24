import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { GetCustomerRisk, RecordUnreachable } from '../../application/risk';

const unreachableBody = z
  .object({
    orderId: z.string().uuid().optional(),
    /** What happened, in staff words; no phone numbers or addresses. */
    reason: z.string().trim().min(1).max(300),
  })
  .strict();

/** Explainable customer risk (directive §7): facts and their weights, suggestions for a person, never a label. */
@ApiTags('risk')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class RiskController {
  constructor(
    private readonly risk: GetCustomerRisk,
    private readonly unreachable: RecordUnreachable,
  ) {}

  @Get('customers/:id/risk')
  @TenantResource('customer')
  @RequirePermission('orders.read')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.risk.execute(auth, id);
  }

  /** Records that the customer could not be reached to confirm (the only event a person enters). 400 ORDER_NOT_OF_CUSTOMER, 409 CUSTOMER_ERASED. */
  @Post('customers/:id/risk-events')
  @ApiZodBody(unreachableBody)
  @TenantResource('customer', { exampleBody: { reason: 'Gọi 3 lần không nghe máy' } })
  @RequirePermission('customers.manage')
  record(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(unreachableBody, body);
    return this.unreachable.execute(auth, id, { orderId: b.orderId ?? null, reason: b.reason });
  }
}
