import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { ApiTags } from '@nestjs/swagger';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { parseInput } from '../../../../shared/interface/validation';
import { GrantMemberRole, RevokeMemberRole } from '../../application/use-cases/dedicated-roles';
import { GetMember, GetRole, ListMembers, ListRoles, SetMemberRoles } from '../../application/use-cases/members';
import { dedicatedRoleBody, roleChangeReason } from './role-schemas';

const setRolesBody = z.object({ roles: z.array(z.string().min(1).max(63)).max(20), reason: roleChangeReason });

@ApiTags('members')
@ApiProblems(400, 401, 403, 404, 409)
@Controller('members')
export class MembersController {
  constructor(
    private readonly listMembers: ListMembers,
    private readonly getMember: GetMember,
    private readonly setMemberRoles: SetMemberRoles,
    private readonly grantMemberRole: GrantMemberRole,
    private readonly revokeMemberRole: RevokeMemberRole,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('members.read')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.listMembers.execute(auth) };
  }

  @Get(':id')
  @TenantResource('membership')
  @RequirePermission('members.read')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getMember.execute(auth, id);
  }

  @Put(':id/roles')
  @ApiZodBody(setRolesBody)
  @TenantResource('membership', { exampleBody: { roles: ['auditor'], reason: 'kiểm toán quý' } })
  @RequirePermission('members.manage')
  setRoles(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(setRolesBody, body);
    return this.setMemberRoles.execute(auth, id, b.roles, b.reason);
  }

  /** Grants one dedicated carrier role (ADR-016 O-20; shop owner only). Idempotent: `changed` is false when it was held. */
  @Post(':id/dedicated-roles/grant')
  @HttpCode(200)
  @ApiZodBody(dedicatedRoleBody)
  @TenantResource('membership', { exampleBody: { role: 'carrier_file_submitter', reason: 'phụ trách File B' } })
  @RequirePermission('members.manage')
  grant(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(dedicatedRoleBody, body);
    return this.grantMemberRole.execute(auth, id, b.role, b.reason);
  }

  /** Revokes one dedicated carrier role of a member (O-20; shop owner only). Idempotent. */
  @Post(':id/dedicated-roles/revoke')
  @HttpCode(200)
  @ApiZodBody(dedicatedRoleBody)
  @TenantResource('membership', { exampleBody: { role: 'carrier_file_submitter', reason: 'đổi nhiệm vụ' } })
  @RequirePermission('members.manage')
  revoke(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(dedicatedRoleBody, body);
    return this.revokeMemberRole.execute(auth, id, b.role, b.reason);
  }
}

@ApiTags('members')
@ApiProblems(400, 401, 403, 404)
@Controller('roles')
export class RolesController {
  constructor(
    private readonly listRoles: ListRoles,
    private readonly getRole: GetRole,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('members.read')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.listRoles.execute(auth) };
  }

  @Get(':id')
  @TenantResource('role')
  @RequirePermission('members.read')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getRole.execute(auth, id);
  }
}
