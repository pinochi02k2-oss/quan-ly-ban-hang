import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../auth/auth-context';
import { Auth, RequirePermission, TenantCollection } from '../common/decorators';
import { parseInput } from '../common/validation';
import { Db } from '../db/db.service';
import { AuditService } from './audit.service';

const listQuery = z.object({
  afterSeq: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

@Controller('audit-events')
export class AuditController {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('audit.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(listQuery, query);
    const items = await this.db.withTenant(auth, (tx) => this.audit.list(tx, q.afterSeq, q.limit));
    return { items };
  }

  @Get('verify')
  @TenantCollection()
  @RequirePermission('audit.read')
  verify(@Auth() auth: AuthContext) {
    return this.db.withTenant(auth, (tx) => this.audit.verify(tx));
  }
}
