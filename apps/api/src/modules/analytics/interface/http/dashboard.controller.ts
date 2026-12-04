import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection } from '../../../../shared/interface/decorators';
import { ApiProblems } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { GetDashboard } from '../../application/dashboard';

const query = z.object({ from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional() });

@ApiTags('analytics')
@ApiProblems(400, 401, 403)
@Controller()
export class DashboardController {
  constructor(private readonly dashboard: GetDashboard) {}

  /** The shop dashboard (FR-ANA-1) for a period (default: the last 30 days). 400 PERIOD_INVALID / PERIOD_TOO_LONG. */
  @Get('dashboard')
  @TenantCollection()
  @RequirePermission('analytics.read')
  get(@Auth() auth: AuthContext, @Query() q: unknown) {
    const p = parseInput(query, q);
    return this.dashboard.execute(auth, { from: p.from ? new Date(p.from) : null, to: p.to ? new Date(p.to) : null });
  }
}
