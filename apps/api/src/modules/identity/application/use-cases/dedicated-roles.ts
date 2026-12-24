import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { containsContactData } from '../../../../shared/domain/contact-data';
import { conflict, forbidden, invalid, notFound } from '../../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { Outbox } from '../../../outbox/application/outbox.port';
import { dedicatedRole, grantRefusal, type DedicatedRole } from '../../domain/dedicated-roles';
import { MembersRepository, type MemberView } from '../ports';

export interface DedicatedRoleChange {
  member: MemberView;
  /** False when nothing changed (the grant or revocation is idempotent). */
  changed: boolean;
}

/** The status of each refusal: a rule about who acts is 403, a rule about the state of the member is 409. */
const REFUSAL_STATUS = { GRANTOR_NOT_OWNER: 'forbidden', SELF_GRANT_NOT_ALLOWED: 'forbidden', RECIPIENT_NOT_ELIGIBLE: 'conflict', ROLE_CONFLICT: 'conflict', MEMBER_NOT_ACTIVE: 'conflict' } as const;

function requireDedicated(roleCode: string): DedicatedRole {
  const role = dedicatedRole(roleCode);
  if (!role) throw invalid('NOT_A_DEDICATED_ROLE', { role: roleCode });
  return role;
}

/** O-19: no Central Operations operator grants, revokes or uses a dedicated role (second layer after delegable_scopes). */
function refuseOperator(auth: AuthContext): void {
  if (auth.actor.kind === 'operator') throw forbidden('OPERATOR_NOT_ALLOWED');
}

/**
 * Shared steps of a dedicated-role change: the tenant role lock taken exclusively (O-21 rank 3; it waits for a running
 * resolution or File B start once those hold it shared), then the member row (rank 4), then the change and its audit
 * (rank 9, last).
 */
abstract class DedicatedRoleChangeBase {
  constructor(
    protected readonly tx: TransactionRunner,
    protected readonly members: MembersRepository,
    protected readonly audit: AuditLog,
    protected readonly outbox: Outbox,
  ) {}

  protected async record(
    t: Tx,
    auth: AuthContext,
    p: { action: 'membership.role_granted' | 'membership.role_revoked'; kind: 'GRANT' | 'REVOKE' | 'SELF_REVOKE'; membershipId: string; recipientUserId: string; role: string; before: string[]; after: string[]; reason: string },
  ): Promise<void> {
    await this.audit.record(t, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: p.action,
      entityType: 'membership',
      entityId: p.membershipId,
      data: { kind: p.kind, role: p.role, recipientUserId: p.recipientUserId, before: p.before, after: p.after, reason: p.reason },
    });
    await this.outbox.enqueue(t, auth.tenantId, 'membership.roles_changed', { membershipId: p.membershipId, before: p.before, after: p.after });
  }

  protected async revoke(t: Tx, auth: AuthContext, membershipId: string, role: DedicatedRole, reason: string, kind: 'REVOKE' | 'SELF_REVOKE'): Promise<DedicatedRoleChange> {
    const member = await this.members.get(t, membershipId);
    if (!member) throw notFound();
    const roles = await this.members.findRolesByCodes(t, [role.code]);
    const roleId = roles[0]?.id;
    if (!roleId) throw notFound();
    const before = await this.members.roleCodesOf(t, membershipId);
    if (!(await this.members.removeRole(t, membershipId, roleId))) return { member, changed: false };
    const after = await this.members.roleCodesOf(t, membershipId);
    await this.record(t, auth, { action: 'membership.role_revoked', kind, membershipId, recipientUserId: member.userId, role: role.code, before, after, reason });
    const updated = await this.members.get(t, membershipId);
    if (!updated) throw notFound();
    return { member: updated, changed: true };
  }
}

/**
 * Grants one dedicated role to another member (O-20). Only a `shop_owner` (O-29, O-31), never to oneself (O-27),
 * only to an eligible, active member (O-17, O-32), never while the member holds another role of the group
 * (`ROLE_CONFLICT`, O-34). Every other role and its `granted_at`/`granted_by` stays (ROL-02). Idempotent; audited
 * as `membership.role_granted` with a reason. The database trigger and unique index of 0042 check the same again.
 */
@Injectable()
export class GrantMemberRole extends DedicatedRoleChangeBase {
  constructor(tx: TransactionRunner, members: MembersRepository, audit: AuditLog, outbox: Outbox) {
    super(tx, members, audit, outbox);
  }

  async execute(auth: AuthContext, membershipId: string, roleCode: string, reason: string): Promise<DedicatedRoleChange> {
    refuseOperator(auth);
    const role = requireDedicated(roleCode);
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      await this.members.lockRoleChanges(t, auth.tenantId);
      if (!(await this.members.lockMembership(t, membershipId))) throw notFound();
      const member = await this.members.get(t, membershipId);
      if (!member) throw notFound();
      const before = await this.members.roleCodesOf(t, membershipId);
      const refusal = grantRefusal(role, {
        callerRoles: await this.members.roleCodesOf(t, auth.membershipId),
        callerUserId: auth.userId,
        recipientUserId: member.userId,
        recipientRoles: before,
        recipientActive: member.status === 'active',
      });
      if (refusal) throw REFUSAL_STATUS[refusal] === 'forbidden' ? forbidden(refusal) : conflict(refusal, { role: role.code });
      if (before.includes(role.code)) return { member, changed: false };
      const roleId = (await this.members.findRolesByCodes(t, [role.code]))[0]?.id;
      if (!roleId) throw notFound();
      await this.members.addRole(t, { tenantId: auth.tenantId, membershipId, roleId, grantedBy: auth.userId });
      const after = await this.members.roleCodesOf(t, membershipId);
      await this.record(t, auth, { action: 'membership.role_granted', kind: 'GRANT', membershipId, recipientUserId: member.userId, role: role.code, before, after, reason });
      const updated = await this.members.get(t, membershipId);
      if (!updated) throw notFound();
      return { member: updated, changed: true };
    });
  }
}

/** Revokes one dedicated role of a member (O-20): only a `shop_owner` (O-29, O-31); idempotent; audited with a reason. */
@Injectable()
export class RevokeMemberRole extends DedicatedRoleChangeBase {
  constructor(tx: TransactionRunner, members: MembersRepository, audit: AuditLog, outbox: Outbox) {
    super(tx, members, audit, outbox);
  }

  async execute(auth: AuthContext, membershipId: string, roleCode: string, reason: string): Promise<DedicatedRoleChange> {
    refuseOperator(auth);
    const role = requireDedicated(roleCode);
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      await this.members.lockRoleChanges(t, auth.tenantId);
      if (!(await this.members.lockMembership(t, membershipId))) throw notFound();
      if (!(await this.members.roleCodesOf(t, auth.membershipId)).includes(role.grantorRole)) throw forbidden('GRANTOR_NOT_OWNER');
      return this.revoke(t, auth, membershipId, role, reason, 'REVOKE');
    });
  }
}

/**
 * A member gives up their own dedicated role (O-33, O-35, O-38): no member id (it cannot reach anyone else), no
 * `members.manage`, no step-up, and allowed with the restricted token of a member who has not enrolled TOTP yet.
 * It only removes a right; it takes the role lock like any role change; audited with actor = the member.
 */
@Injectable()
export class RevokeOwnDedicatedRole extends DedicatedRoleChangeBase {
  constructor(tx: TransactionRunner, members: MembersRepository, audit: AuditLog, outbox: Outbox) {
    super(tx, members, audit, outbox);
  }

  async execute(auth: AuthContext, roleCode: string, reason: string): Promise<DedicatedRoleChange> {
    refuseOperator(auth);
    const role = requireDedicated(roleCode);
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      await this.members.lockRoleChanges(t, auth.tenantId);
      if (!(await this.members.lockMembership(t, auth.membershipId))) throw notFound();
      return this.revoke(t, auth, auth.membershipId, role, reason, 'SELF_REVOKE');
    });
  }
}
