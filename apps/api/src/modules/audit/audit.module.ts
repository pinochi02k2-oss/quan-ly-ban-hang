import { Module } from '@nestjs/common';
import { AuditLog } from './application/audit-log.port';
import { ListAuditEvents, VerifyAuditChain } from './application/use-cases/audit-queries';
import { PgAuditLog } from './infrastructure/pg-audit-log';
import { AuditController } from './interface/http/audit.controller';

@Module({
  controllers: [AuditController],
  providers: [{ provide: AuditLog, useClass: PgAuditLog }, ListAuditEvents, VerifyAuditChain],
  exports: [AuditLog],
})
export class AuditModule {}
