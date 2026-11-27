import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { BrowseAdminUnits, GetAddressValidation, ValidateOrderAddress } from '../../application/address-validation';

const provinceCode = z.string().regex(/^\d{2}$/, 'province code, 2 digits');
const validateBody = z.object({ carrierCode: z.string().regex(/^[A-Z0-9_]{2,20}$/).nullable().default(null) });

@ApiTags('addresses')
@ApiProblems(400, 401, 403, 404)
@Controller()
export class AddressesController {
  constructor(
    private readonly browse: BrowseAdminUnits,
    private readonly validate: ValidateOrderAddress,
    private readonly latest: GetAddressValidation,
  ) {}

  /** Provinces of the active administrative dataset (post-2025), with its version and readiness. */
  @Get('admin-units/provinces')
  @TenantCollection()
  @RequirePermission('orders.read')
  provinces(@Auth() auth: AuthContext) {
    return this.browse.execute(auth);
  }

  @Get('admin-units/provinces/:code/wards')
  @TenantCollection()
  @RequirePermission('orders.read')
  wards(@Auth() auth: AuthContext, @Param('code') code: string) {
    return this.browse.execute(auth, parseInput(provinceCode, code));
  }

  /** Validates the order's delivery address now (optionally for one carrier) and logs the result. */
  @Post('orders/:id/validate-address')
  @HttpCode(200)
  @ApiZodBody(validateBody)
  @TenantResource('order', { exampleBody: {} })
  @RequirePermission('orders.manage')
  run(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.validate.execute(auth, id, parseInput(validateBody, body).carrierCode);
  }

  /** The latest validation result (null before the first validation). */
  @Get('orders/:id/address-validation')
  @TenantResource('order')
  @RequirePermission('orders.read')
  async get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { validation: await this.latest.execute(auth, id) };
  }
}
