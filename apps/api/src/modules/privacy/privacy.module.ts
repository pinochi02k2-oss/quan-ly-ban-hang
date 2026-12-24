import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PoliciesModule } from '../policies/policies.module';
import { EraseCustomer, ExportCustomerData, PrivacyRepository, RunRetention } from './application/privacy';
import { PgPrivacyRepository } from './infrastructure/pg-privacy.repository';
import { PrivacyController } from './interface/http/privacy.controller';

/** Data-subject requests and retention (10.5, SECURITY_AND_PRIVACY §5). */
@Module({
  imports: [AuditModule, OutboxModule, PoliciesModule],
  controllers: [PrivacyController],
  providers: [{ provide: PrivacyRepository, useClass: PgPrivacyRepository }, RunRetention, ExportCustomerData, EraseCustomer],
  exports: [RunRetention],
})
export class PrivacyModule {}
