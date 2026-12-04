import { Module } from '@nestjs/common';
import { BillingRepository, GetSubscription, PlanLimits, UsageReader } from './application/billing';
import { PgBillingRepository } from './infrastructure/pg-billing.repository';
import { SubscriptionController } from './interface/http/subscription.controller';

/** Plans and usage metering (9.7, FR-BIL-1). Usage is metered by database triggers; no invoicing (FR-BIL-2). */
@Module({
  controllers: [SubscriptionController],
  providers: [{ provide: BillingRepository, useClass: PgBillingRepository }, UsageReader, PlanLimits, GetSubscription],
  exports: [UsageReader, PlanLimits],
})
export class BillingModule {}
