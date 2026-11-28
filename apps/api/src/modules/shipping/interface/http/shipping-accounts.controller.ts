import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ConnectShippingAccount, DisableShippingAccount, ListShippingAccounts, QueueSimulatorFaults } from '../../application/accounts';

const connectBody = z
  .object({
    carrierCode: z.enum(['GHN', 'GHTK']),
    displayName: z.string().trim().min(1).max(100),
    /** Only simulated accounts are accepted until the carrier is SANDBOX_VERIFIED (409 INTEGRATION_NOT_VERIFIED). */
    simulated: z.boolean().default(false),
    pickup: z
      .object({
        name: z.string().trim().min(1).max(100),
        phone: z.string().regex(/^0\d{9}$/),
        addressLine: z.string().trim().min(6).max(200),
        provinceCode: z.string().regex(/^\d{2}$/),
        wardCode: z.string().regex(/^\d{5}$/),
      })
      .strict(),
    defaultService: z.string().regex(/^[A-Z_]{2,30}$/).default('STANDARD'),
  })
  .strict();
const faultsBody = z
  .object({ faults: z.array(z.enum(['TIMEOUT_AFTER_CREATE', 'TIMEOUT_BEFORE_CREATE', 'HTTP_5XX', 'REJECT', 'MALFORMED', 'COD_MISMATCH', 'LOOKUP_UNAVAILABLE'])).min(1).max(50) })
  .strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class ShippingAccountsController {
  constructor(
    private readonly connect: ConnectShippingAccount,
    private readonly listAccounts: ListShippingAccounts,
    private readonly disableAccount: DisableShippingAccount,
    private readonly queueFaults: QueueSimulatorFaults,
  ) {}

  @Post('shipping-accounts')
  @ApiZodBody(connectBody)
  @TenantCreate()
  @RequirePermission('integrations.manage')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.connect.execute(auth, parseInput(connectBody, body));
  }

  @Get('shipping-accounts')
  @TenantCollection()
  @RequirePermission('shipments.read')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.listAccounts.execute(auth) };
  }

  @Post('shipping-accounts/:id/disable')
  @HttpCode(200)
  @TenantResource('shipping_account')
  @RequirePermission('integrations.manage')
  disable(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.disableAccount.execute(auth, id);
  }

  /** Simulated accounts only (409 NOT_A_SIMULATED_ACCOUNT): scripts the next carrier responses for tests and demos. */
  @Post('shipping-accounts/:id/simulator/faults')
  @HttpCode(200)
  @ApiZodBody(faultsBody)
  @TenantResource('shipping_account', { exampleBody: { faults: ['HTTP_5XX'] } })
  @RequirePermission('integrations.manage')
  faults(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.queueFaults.execute(auth, id, parseInput(faultsBody, body).faults);
  }
}
