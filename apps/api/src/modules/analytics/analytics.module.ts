import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { RiskModule } from '../risk/risk.module';
import { DashboardRepository, GetDashboard } from './application/dashboard';
import { PgDashboardRepository } from './infrastructure/pg-dashboard.repository';
import { DashboardController } from './interface/http/dashboard.controller';

/** Shop analytics (9.6): read-only aggregates over the shop's own tables. */
@Module({
  imports: [AuditModule, RiskModule],
  controllers: [DashboardController],
  providers: [{ provide: DashboardRepository, useClass: PgDashboardRepository }, GetDashboard],
})
export class AnalyticsModule {}
