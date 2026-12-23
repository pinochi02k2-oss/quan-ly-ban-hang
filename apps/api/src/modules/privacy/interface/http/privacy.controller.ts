import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { EraseCustomer, ExportCustomerData } from '../../application/privacy';

const eraseBody = z.object({ confirm: z.literal(true) }).strict();

/** Data-subject requests (SECURITY_AND_PRIVACY §5). Correction uses the ordinary customer and address updates. */
@ApiTags('privacy')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class PrivacyController {
  constructor(
    private readonly exporter: ExportCustomerData,
    private readonly eraser: EraseCustomer,
  ) {}

  /** The customer's record, orders, payments, comments and messages, decrypted, as one JSON package. Audited; the DSR is recorded (counts only). */
  @Post('customers/:id/dsr/export')
  @HttpCode(200)
  @TenantResource('customer')
  @RequirePermission('customers.manage')
  export(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.exporter.execute(auth, id);
  }

  /**
   * Pseudonymises the customer, once and for good. Refused (recorded) while an order is open (OPEN_ORDERS) or when
   * already erased. Financial, approval, consent and audit records stay with their ids. Shop owners and admins only.
   * 409 CUSTOMER_BUSY when somebody is working on the customer's orders, comments or messages at this moment: nothing
   * was changed or recorded, ask again.
   */
  @Post('customers/:id/dsr/erase')
  @HttpCode(200)
  @ApiZodBody(eraseBody)
  @TenantResource('customer', { exampleBody: { confirm: true } })
  @RequirePermission('tenant.settings_manage')
  erase(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.eraser.execute(auth, id, parseInput(eraseBody, body));
  }
}
