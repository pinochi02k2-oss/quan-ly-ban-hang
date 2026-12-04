import { Controller, Get } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection } from '../../../../shared/interface/decorators';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { GetSubscription } from '../../application/billing';

@ApiTags('billing')
@ApiProblems(401, 403)
@Controller()
export class SubscriptionController {
  constructor(private readonly subscription: GetSubscription) {}

  /** The shop's plan, its limits and this month's metered usage (FR-BIL-1). No invoicing yet. */
  @Get('subscription')
  @TenantCollection()
  @RequirePermission('analytics.read')
  get(@Auth() auth: AuthContext) {
    return this.subscription.execute(auth);
  }
}
