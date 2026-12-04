import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { z } from 'zod';
import { ApiTags } from '@nestjs/swagger';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { parseInput } from '../../../../shared/interface/validation';
import { GetMember, GetRole, ListMembers, ListRoles, SetMemberRoles } from '../../application/use-cases/members';

const setRolesBody = z.object({ roles: z.array(z.string().min(1).max(63)).max(20) });

@ApiTags('members')
@ApiProblems(400, 401, 403, 404, 409)
@Controller('members')
export class MembersController {
  constructor(
    private readonly listMembers: ListMembers,
    private readonly getMember: GetMember,
    private readonly setMemberRoles: SetMemberRoles,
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
  @TenantResource('membership', { exampleBody: { roles: ['auditor'] } })
  @RequirePermission('members.manage')
  setRoles(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.setMemberRoles.execute(auth, id, parseInput(setRolesBody, body).roles);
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
