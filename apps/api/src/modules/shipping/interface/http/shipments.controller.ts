import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { PushSimulatorTracking } from '../../application/accounts';
import { ReadShipments, RefreshShipment, ResolveShipmentException } from '../../application/tracking';
import { SHIPMENT_STATUSES } from '../../domain/tracking';

const listQuery = z.object({ status: z.string().optional() }).transform((q, ctx) => {
  if (!q.status) return null;
  const list = q.status.split(',');
  const bad = list.filter((s) => !(SHIPMENT_STATUSES as readonly string[]).includes(s));
  if (bad.length > 0) ctx.addIssue({ code: 'custom', message: `unknown status ${bad.join(', ')}`, path: ['status'] });
  return list as (typeof SHIPMENT_STATUSES)[number][];
});
const exceptionsQuery = z.object({ status: z.enum(['OPEN', 'RESOLVED']).optional() });
const resolveBody = z.object({ resolution: z.string().trim().min(1).max(500) }).strict();
const simTrackingBody = z.object({ waybill: z.string().min(1).max(60), rawStatus: z.string().min(1).max(100), occurredAt: z.iso.datetime({ offset: true }) }).strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class ShipmentsController {
  constructor(
    private readonly read: ReadShipments,
    private readonly refresh: RefreshShipment,
    private readonly resolve: ResolveShipmentException,
    private readonly simTracking: PushSimulatorTracking,
  ) {}

  @Get('shipments')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.read.list(auth, parseInput(listQuery, query)) };
  }

  /** A shipment with its tracking history (every event kept, with what it did) and its exceptions. */
  @Get('shipments/:id')
  @TenantResource('shipment')
  @RequirePermission('shipments.read')
  one(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.one(auth, id);
  }

  /** Polls the carrier now for this shipment's tracking. 409 CARRIER_TRACKING_UNAVAILABLE. */
  @Post('shipments/:id/refresh')
  @HttpCode(200)
  @TenantResource('shipment')
  @RequirePermission('shipments.read')
  poll(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.refresh.execute({ tenantId: auth.tenantId, userId: auth.userId }, id);
  }

  @Get('shipment-exceptions')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async exceptions(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.read.exceptions(auth, parseInput(exceptionsQuery, query).status) };
  }

  @Post('shipment-exceptions/:id/resolve')
  @HttpCode(200)
  @ApiZodBody(resolveBody)
  @TenantResource('shipment_exception', { exampleBody: { resolution: 'đã gọi hãng cập nhật COD' } })
  @RequirePermission('shipments.dispatch')
  resolveOne(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.resolve.execute(auth, id, parseInput(resolveBody, body).resolution);
  }

  /** Simulated accounts only: what the simulated carrier will report for a waybill on the next poll (tests, demos). */
  @Post('shipping-accounts/:id/simulator/tracking')
  @HttpCode(200)
  @ApiZodBody(simTrackingBody)
  @TenantResource('shipping_account', { exampleBody: { waybill: 'SIMGHN0000000000', rawStatus: 'sim.picked_up', occurredAt: '2026-11-28T08:00:00+07:00' } })
  @RequirePermission('integrations.manage')
  pushTracking(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(simTrackingBody, body);
    return this.simTracking.execute(auth, id, { waybill: b.waybill, rawStatus: b.rawStatus, occurredAt: new Date(b.occurredAt) });
  }
}
