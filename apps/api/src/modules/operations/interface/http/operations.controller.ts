import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, PlatformScoped, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import {
  AssignOperator,
  GrantServiceAuthorization,
  ListMyShops,
  ListServiceAuthorizations,
  OpsDashboardSummary,
  RevokeServiceAuthorization,
} from '../../application/use-cases';

/** O-42 (11.B.5): every grant, re-grant and revocation carries a reason, kept on the row and in the audit record. */
const authorizationReason = z.string().trim().min(3).max(500);
const grantBody = z.object({
  scopes: z.array(z.string().min(1).max(63)).min(1).max(50),
  validUntil: z.iso.datetime(),
  termsVersion: z.string().min(1).max(50),
  reason: authorizationReason,
});
const revokeBody = z.object({ reason: authorizationReason });

const assignBody = z.object({
  tenantId: z.uuid(),
  operatorUserId: z.uuid(),
  operatorRole: z.string().regex(/^ops_[a-z_]+$/),
  serviceAuthorizationId: z.uuid(),
  validUntil: z.iso.datetime().optional(),
});

/** Shop side: grant / list / revoke managed-operations access for our company. */
@ApiTags('central-operations')
@ApiProblems(400, 401, 403, 404, 409)
@Controller('service-authorizations')
export class ServiceAuthorizationsController {
  constructor(
    private readonly grant: GrantServiceAuthorization,
    private readonly list: ListServiceAuthorizations,
    private readonly revoke: RevokeServiceAuthorization,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('tenant.authorize_operations')
  async index(@Auth() auth: AuthContext) {
    return { items: await this.list.execute(auth) };
  }

  @Post()
  @ApiZodBody(grantBody)
  @TenantCreate()
  @RequirePermission('tenant.authorize_operations')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    const b = parseInput(grantBody, body);
    return this.grant.execute(auth, { scopes: b.scopes, validUntil: new Date(b.validUntil), termsVersion: b.termsVersion, reason: b.reason });
  }

  @Post(':id/revoke')
  @HttpCode(200)
  @ApiZodBody(revokeBody)
  @TenantResource('service_authorization', { exampleBody: { reason: 'kết thúc hợp đồng' } })
  @RequirePermission('tenant.authorize_operations')
  revokeOne(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.revoke.execute(auth, id, parseInput(revokeBody, body).reason);
  }
}

/** Platform side: operator's shops, central dashboard, assignments (ADR-005). */
@ApiTags('central-operations')
@ApiProblems(400, 401, 403, 404, 409)
@Controller('ops')
export class OperationsController {
  constructor(
    private readonly myShops: ListMyShops,
    private readonly dashboard: OpsDashboardSummary,
    private readonly assign: AssignOperator,
  ) {}

  @Get('shops')
  @PlatformScoped()
  async shops(@Auth() auth: AuthContext) {
    return { items: await this.myShops.execute(auth) };
  }

  @Get('dashboard/summary')
  @PlatformScoped()
  async summary(@Auth() auth: AuthContext) {
    return { items: await this.dashboard.execute(auth) };
  }

  @Post('assignments')
  @ApiZodBody(assignBody)
  @PlatformScoped()
  createAssignment(@Auth() auth: AuthContext, @Body() body: unknown) {
    const b = parseInput(assignBody, body);
    return this.assign.execute(auth, {
      tenantId: b.tenantId,
      operatorUserId: b.operatorUserId,
      operatorRole: b.operatorRole,
      serviceAuthorizationId: b.serviceAuthorizationId,
      validUntil: b.validUntil ? new Date(b.validUntil) : null,
    });
  }
}
