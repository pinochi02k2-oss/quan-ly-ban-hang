import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth-context';
import type { Tx } from '../db/db.service';
import { OutboxService } from '../outbox/outbox.service';

const MEMBER_SELECT = `
  SELECT m.id, m.user_id AS "userId", u.email, u.display_name AS "displayName", m.status,
         m.created_at AS "createdAt",
         coalesce(array_agg(r.code ORDER BY r.code) FILTER (WHERE r.code IS NOT NULL), '{}') AS roles
    FROM memberships m
    JOIN users u ON u.id = m.user_id
    LEFT JOIN membership_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
    LEFT JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id`;

const ROLE_SELECT = `
  SELECT r.id, r.code, r.name, r.is_system AS "isSystem",
         coalesce(array_agg(rp.permission_code ORDER BY rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
    FROM roles r
    LEFT JOIN role_permissions rp ON rp.tenant_id = r.tenant_id AND rp.role_id = r.id`;

@Injectable()
export class MembersService {
  constructor(
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  async list(tx: Tx) {
    const { rows } = await tx.query(`${MEMBER_SELECT} GROUP BY m.id, u.id ORDER BY lower(u.email)`);
    return rows;
  }

  async get(tx: Tx, id: string) {
    const { rows } = await tx.query(`${MEMBER_SELECT} WHERE m.id = $1 GROUP BY m.id, u.id`, [id]);
    if (!rows[0]) throw new NotFoundException({ error: 'not_found' });
    return rows[0];
  }

  async listRoles(tx: Tx) {
    const { rows } = await tx.query(`${ROLE_SELECT} GROUP BY r.id ORDER BY r.code`);
    return rows;
  }

  async getRole(tx: Tx, id: string) {
    const { rows } = await tx.query(`${ROLE_SELECT} WHERE r.id = $1 GROUP BY r.id`, [id]);
    if (!rows[0]) throw new NotFoundException({ error: 'not_found' });
    return rows[0];
  }

  /** Replaces a member's roles. Only owners may grant or revoke tenant_owner; the last owner stays. */
  async setRoles(tx: Tx, auth: AuthContext, membershipId: string, roleCodes: string[]) {
    // Serialise role changes per tenant so the "last owner" check cannot race.
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended('roles:' || $1, 0))", [auth.tenantId]);

    const target = await tx.query('SELECT id FROM memberships WHERE id = $1 FOR UPDATE', [membershipId]);
    if (target.rowCount === 0) throw new NotFoundException({ error: 'not_found' });

    const wanted = [...new Set(roleCodes)].sort();
    const roles = await tx.query<{ id: string; code: string }>('SELECT id, code FROM roles WHERE code = ANY($1)', [wanted]);
    if (roles.rowCount !== wanted.length) {
      const known = new Set(roles.rows.map((r) => r.code));
      throw new BadRequestException({ error: 'unknown_role', roles: wanted.filter((c) => !known.has(c)) });
    }

    const before = (
      await tx.query<{ code: string }>(
        `SELECT r.code FROM membership_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
          WHERE mr.membership_id = $1 ORDER BY r.code`,
        [membershipId],
      )
    ).rows.map((r) => r.code);

    const ownerChange = before.includes('tenant_owner') !== wanted.includes('tenant_owner');
    if (ownerChange) {
      const callerIsOwner = await tx.query(
        `SELECT 1 FROM membership_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
          WHERE mr.membership_id = $1 AND r.code = 'tenant_owner'`,
        [auth.membershipId],
      );
      if (callerIsOwner.rowCount === 0) throw new ForbiddenException({ error: 'owner_role_requires_owner' });
    }

    await tx.query('DELETE FROM membership_roles WHERE membership_id = $1', [membershipId]);
    for (const role of roles.rows) {
      await tx.query(
        'INSERT INTO membership_roles (tenant_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4)',
        [auth.tenantId, membershipId, role.id, auth.userId],
      );
    }

    const owners = await tx.query(
      `SELECT 1 FROM membership_roles mr
         JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
         JOIN memberships m ON m.tenant_id = mr.tenant_id AND m.id = mr.membership_id
        WHERE r.code = 'tenant_owner' AND m.status = 'active'`,
    );
    if (owners.rowCount === 0) throw new ConflictException({ error: 'last_owner' });

    await this.audit.record(tx, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'membership.roles_changed',
      entityType: 'membership',
      entityId: membershipId,
      data: { before, after: wanted },
    });
    await this.outbox.enqueue(tx, auth.tenantId, 'membership.roles_changed', { membershipId, before, after: wanted });
    return this.get(tx, membershipId);
  }
}
