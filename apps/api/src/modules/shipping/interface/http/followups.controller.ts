import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ListFollowUps, ResolveFollowUp } from '../../application/followup';

const listQuery = z.object({
  status: z.enum(['ACTIVE', 'HANDED_TO_STAFF', 'STOPPED']).optional(),
  shipmentId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const resolveBody = z.object({ note: z.string().trim().min(1).max(500) }).strict();

/** Shipper follow-ups (FR-FUP-1..3): what was sent, when, and those waiting for a person. */
@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class FollowUpsController {
  constructor(
    private readonly lister: ListFollowUps,
    private readonly resolver: ResolveFollowUp,
  ) {}

  @Get('shipment-followups')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(listQuery, query);
    return { items: await this.lister.execute(auth, { status: q.status ?? null, shipmentId: q.shipmentId ?? null, limit: q.limit }) };
  }

  /** A person resolved it: the follow-up stops for good (no further request is sent). 409 FOLLOWUP_ALREADY_STOPPED. */
  @Post('shipment-followups/:id/resolve')
  @HttpCode(200)
  @ApiZodBody(resolveBody)
  @TenantResource('shipment_followup', { exampleBody: { note: 'Đã gọi bưu cục' } })
  @RequirePermission('shipments.dispatch')
  resolve(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.resolver.execute(auth, id, parseInput(resolveBody, body).note);
  }
}
