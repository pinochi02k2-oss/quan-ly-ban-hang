import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { ApiTags } from '@nestjs/swagger';
import { ApiProblems } from '../../../../shared/interface/openapi';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection } from '../../../../shared/interface/decorators';
import { parseInput } from '../../../../shared/interface/validation';
import { ListAuditEvents, VerifyAuditChain } from '../../application/use-cases/audit-queries';

const listQuery = z.object({
  afterSeq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

@ApiTags('audit')
@ApiProblems(400, 401, 403)
@Controller('audit-logs')
export class AuditController {
  constructor(
    private readonly listEvents: ListAuditEvents,
    private readonly verifyChain: VerifyAuditChain,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('audit.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(listQuery, query);
    return { items: await this.listEvents.execute(auth, q.afterSeq, q.limit) };
  }

  @Get('verify')
  @TenantCollection()
  @RequirePermission('audit.read')
  verify(@Auth() auth: AuthContext) {
    return this.verifyChain.execute(auth);
  }
}
