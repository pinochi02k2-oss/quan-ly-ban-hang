import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { conflict, forbidden, invalid, notFound } from '../../../../shared/application/errors';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { Outbox } from '../../../outbox/application/outbox.port';
import { MembersRepository, type MemberView, type MeProfile, type RoleView } from '../ports';
import { IdentityRepository } from '../ports';

const OWNER_ROLE = 'tenant_owner';

@Injectable()
export class GetMe {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly identity: IdentityRepository,
  ) {}

  async execute(auth: AuthContext): Promise<MeProfile & { membershipId: string; scope: string; permissions: string[] }> {
    const profile = await this.tx.inTenant(auth, (t) => this.identity.getProfile(t, auth.userId, auth.tenantId));
    return { ...profile, membershipId: auth.membershipId, scope: auth.scope, permissions: [...auth.permissions].sort() };
  }
}

@Injectable()
export class ListMembers {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly members: MembersRepository,
  ) {}

  execute(auth: AuthContext): Promise<MemberView[]> {
    return this.tx.inTenant(auth, (t) => this.members.list(t));
  }
}

@Injectable()
export class GetMember {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly members: MembersRepository,
  ) {}

  async execute(auth: AuthContext, membershipId: string): Promise<MemberView> {
    const m = await this.tx.inTenant(auth, (t) => this.members.get(t, membershipId));
    if (!m) throw notFound();
    return m;
  }
}

@Injectable()
export class ListRoles {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly members: MembersRepository,
  ) {}

  execute(auth: AuthContext): Promise<RoleView[]> {
    return this.tx.inTenant(auth, (t) => this.members.listRoles(t));
  }
}

@Injectable()
export class GetRole {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly members: MembersRepository,
  ) {}

  async execute(auth: AuthContext, roleId: string): Promise<RoleView> {
    const r = await this.tx.inTenant(auth, (t) => this.members.getRole(t, roleId));
    if (!r) throw notFound();
    return r;
  }
}

/** Replaces a member's roles. Only owners may grant or revoke the owner role; the last owner stays. */
@Injectable()
export class SetMemberRoles {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly members: MembersRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, membershipId: string, roleCodes: string[]): Promise<MemberView> {
    return this.tx.inTenant(auth, async (t) => {
      await this.members.lockRoleChanges(t, auth.tenantId);
      if (!(await this.members.lockMembership(t, membershipId))) throw notFound();

      const wanted = [...new Set(roleCodes)].sort();
      const roles = await this.members.findRolesByCodes(t, wanted);
      if (roles.length !== wanted.length) {
        const known = new Set(roles.map((r) => r.code));
        throw invalid('UNKNOWN_ROLE', { roles: wanted.filter((c) => !known.has(c)) });
      }

      const before = await this.members.roleCodesOf(t, membershipId);
      if (before.includes(OWNER_ROLE) !== wanted.includes(OWNER_ROLE)) {
        const callerRoles = await this.members.roleCodesOf(t, auth.membershipId);
        if (!callerRoles.includes(OWNER_ROLE)) throw forbidden('OWNER_ROLE_REQUIRES_OWNER');
      }

      await this.members.replaceRoles(t, { tenantId: auth.tenantId, membershipId, roleIds: roles.map((r) => r.id), grantedBy: auth.userId });
      if ((await this.members.countActiveOwners(t)) === 0) throw conflict('LAST_OWNER');

      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'membership.roles_changed',
        entityType: 'membership',
        entityId: membershipId,
        data: { before, after: wanted },
      });
      await this.outbox.enqueue(t, auth.tenantId, 'membership.roles_changed', { membershipId, before, after: wanted });
      const updated = await this.members.get(t, membershipId);
      if (!updated) throw notFound();
      return updated;
    });
  }
}
