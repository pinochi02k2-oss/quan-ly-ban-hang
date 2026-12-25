import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { DecidePolicy, ListPolicies, ProposePolicy } from '../../application/policies';
import { POLICY_KEYS, type PolicyKey } from '../../domain/policies';

const proposeBody = z.object({
  /** Validated against the key's strict schema (see GET /policies for the current values). */
  value: z.record(z.string(), z.unknown()),
  reason: z.string().trim().min(1).max(500),
});
// The domain catalog is the only list of keys (a second hard-coded list drifted in 7.6).
const keyParam = z.enum(POLICY_KEYS as [PolicyKey, ...PolicyKey[]]);

@ApiTags('policies')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class PoliciesController {
  constructor(
    private readonly listPolicies: ListPolicies,
    private readonly proposePolicy: ProposePolicy,
    private readonly decidePolicy: DecidePolicy,
  ) {}

  /** Effective values (default until a version is approved) and the full version history per key. */
  @Get('policies')
  @TenantCollection()
  @RequirePermission('tenant.settings_manage')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.listPolicies.execute(auth) };
  }

  /** Proposes a new version; 409 POLICY_PROPOSAL_OPEN while another proposal for the key waits. */
  @Post('policies/:key/versions')
  @ApiZodBody(proposeBody)
  @TenantCreate()
  @RequirePermission('tenant.settings_manage')
  propose(@Auth() auth: AuthContext, @Param('key') key: string, @Body() body: unknown) {
    const b = parseInput(proposeBody, body);
    return this.proposePolicy.execute(auth, parseInput(keyParam, key), b.value, b.reason);
  }

  /**
   * Shop owner only (403 SHOP_OWNER_REQUIRED). Activates the version and supersedes the previous one. 409 POLICY_BUSY when decisions,
   * submissions, new orders or batches of comments keep using this policy for more than 3 seconds: nothing was changed, the same call can be made again.
   */
  @Post('policy-versions/:id/approve')
  @HttpCode(200)
  @TenantResource('policy_version')
  @RequirePermission('tenant.settings_manage')
  approve(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.decidePolicy.execute(auth, id, 'APPROVE');
  }

  @Post('policy-versions/:id/reject')
  @HttpCode(200)
  @TenantResource('policy_version')
  @RequirePermission('tenant.settings_manage')
  reject(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.decidePolicy.execute(auth, id, 'REJECT');
  }
}
