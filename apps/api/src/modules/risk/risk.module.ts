import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CustomersModule } from '../customers/customers.module';
import { PoliciesModule } from '../policies/policies.module';
import { GetCustomerRisk, RecordShipmentOutcome, RecordUnreachable, RiskRepository } from './application/risk';
import { PgRiskRepository } from './infrastructure/pg-risk.repository';
import { RiskController } from './interface/http/risk.controller';

/** Explainable customer risk (9.4). Read-only towards orders, payments and customers: it records facts and suggests. */
@Module({
  imports: [AuditModule, CustomersModule, PoliciesModule],
  controllers: [RiskController],
  providers: [{ provide: RiskRepository, useClass: PgRiskRepository }, RecordShipmentOutcome, RecordUnreachable, GetCustomerRisk],
  exports: [RecordShipmentOutcome, GetCustomerRisk],
})
export class RiskModule {}
