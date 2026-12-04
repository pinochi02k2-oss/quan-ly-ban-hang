import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AuditModule } from '../audit/audit.module';
import { OperationsRepository, OperatorAccess } from './application/ports';
import {
  AssignOperator,
  GrantServiceAuthorization,
  ListMyShops,
  ListServiceAuthorizations,
  OpsDashboardSummary,
  RevokeServiceAuthorization,
} from './application/use-cases';
import { PgOperationsRepository, PgOperatorAccess } from './infrastructure/pg-operations.repository';
import { OperationsController, ServiceAuthorizationsController } from './interface/http/operations.controller';

@Module({
  imports: [AuditModule, BillingModule],
  controllers: [ServiceAuthorizationsController, OperationsController],
  providers: [
    { provide: OperationsRepository, useClass: PgOperationsRepository },
    { provide: OperatorAccess, useClass: PgOperatorAccess },
    GrantServiceAuthorization,
    ListServiceAuthorizations,
    RevokeServiceAuthorization,
    AssignOperator,
    ListMyShops,
    OpsDashboardSummary,
  ],
  exports: [OperatorAccess],
})
export class OperationsModule {}
