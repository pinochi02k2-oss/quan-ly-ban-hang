import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ImportCodRemittance, ReadRemittances } from '../../application/remittance';

const importBody = z
  .object({
    carrierCode: z.string().regex(/^[A-Z0-9_]{2,20}$/),
    filename: z.string().trim().min(1).max(200),
    /** The remittance statement as text (CSV UTF-8, header row first). */
    csv: z.string().min(1).max(2_000_000),
  })
  .strict();
const outstandingQuery = z.object({ carrierCode: z.string().regex(/^[A-Z0-9_]{2,20}$/).optional() });

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class RemittancesController {
  constructor(
    private readonly importRemittance: ImportCodRemittance,
    private readonly read: ReadRemittances,
  ) {}

  /** Imports a carrier COD remittance statement and reconciles it per shipment (MATCHED / SHORT / OVER). 409 FILE_ALREADY_IMPORTED. */
  @Post('cod-remittances')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(importBody)
  @TenantCreate()
  @RequirePermission('reconciliation.manage')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.importRemittance.execute(auth, parseInput(importBody, body));
  }

  @Get('cod-remittances')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.read.list(auth) };
  }

  /** MISSING: delivered shipments with COD the carrier has not remitted yet. */
  @Get('cod-remittances/outstanding')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async outstanding(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.read.outstanding(auth, parseInput(outstandingQuery, query).carrierCode ?? null) };
  }

  @Get('cod-remittances/:id')
  @TenantResource('cod_remittance')
  @RequirePermission('shipments.read')
  one(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.one(auth, id);
  }
}
