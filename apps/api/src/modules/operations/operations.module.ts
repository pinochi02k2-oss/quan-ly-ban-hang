import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module';
import { AuditModule } from '../audit/audit.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ImportWarningRepository, ImportWarnings, ReadImportWarning, SweepImportWarning } from './application/import-warning';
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
import { PgImportWarningRepository } from './infrastructure/pg-import-warning.repository';
import { ImportWarningController } from './interface/http/import-warning.controller';
import { OperationsController, ServiceAuthorizationsController } from './interface/http/operations.controller';

@Module({
  imports: [AuditModule, BillingModule, OutboxModule],
  controllers: [ServiceAuthorizationsController, OperationsController, ImportWarningController],
  providers: [
    { provide: OperationsRepository, useClass: PgOperationsRepository },
    { provide: OperatorAccess, useClass: PgOperatorAccess },
    { provide: ImportWarningRepository, useClass: PgImportWarningRepository },
    ImportWarnings,
    ReadImportWarning,
    SweepImportWarning,
    GrantServiceAuthorization,
    ListServiceAuthorizations,
    RevokeServiceAuthorization,
    AssignOperator,
    ListMyShops,
    OpsDashboardSummary,
  ],
  exports: [OperatorAccess, ImportWarnings],
})
export class OperationsModule {}
