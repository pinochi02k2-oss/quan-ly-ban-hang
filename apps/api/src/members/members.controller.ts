import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../auth/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../common/decorators';
import { parseInput } from '../common/validation';
import { Db } from '../db/db.service';
import { MembersService } from './members.service';

const setRolesBody = z.object({ roles: z.array(z.string().min(1).max(63)).max(20) });

@Controller('members')
export class MembersController {
  constructor(
    private readonly db: Db,
    private readonly members: MembersService,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('members.read')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.db.withTenant(auth, (tx) => this.members.list(tx)) };
  }

  @Get(':id')
  @TenantResource('membership')
  @RequirePermission('members.read')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(auth, (tx) => this.members.get(tx, id));
  }

  @Put(':id/roles')
  @TenantResource('membership', { exampleBody: { roles: ['auditor'] } })
  @RequirePermission('members.manage')
  setRoles(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(setRolesBody, body);
    return this.db.withTenant(auth, (tx) => this.members.setRoles(tx, auth, id, b.roles));
  }
}

@Controller('roles')
export class RolesController {
  constructor(
    private readonly db: Db,
    private readonly members: MembersService,
  ) {}

  @Get()
  @TenantCollection()
  @RequirePermission('members.read')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.db.withTenant(auth, (tx) => this.members.listRoles(tx)) };
  }

  @Get(':id')
  @TenantResource('role')
  @RequirePermission('members.read')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.withTenant(auth, (tx) => this.members.getRole(tx, id));
  }
}
