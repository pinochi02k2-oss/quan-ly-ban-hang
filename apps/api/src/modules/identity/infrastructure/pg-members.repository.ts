import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { conflict } from '../../../shared/application/errors';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { MembersRepository, type MemberView, type RoleView } from '../application/ports';

const memberRow = z.object({
  id: z.string(),
  userId: z.string(),
  email: z.string(),
  displayName: z.string(),
  status: z.string(),
  createdAt: z.date(),
  roles: z.array(z.string()),
});
const roleRow = z.object({ id: z.string(), code: z.string(), name: z.string(), isSystem: z.boolean(), permissions: z.array(z.string()) });
const idCodeRow = z.object({ id: z.string(), code: z.string() });
const codeRow = z.object({ code: z.string() });
const countRow = z.object({ n: z.number().int() });

function pgError(err: unknown): { code?: string; constraint?: string } {
  return typeof err === 'object' && err !== null ? err : {};
}

const MEMBER_SELECT = `
  SELECT m.id, m.user_id AS "userId", u.email, u.display_name AS "displayName", m.status,
         m.created_at AS "createdAt",
         coalesce(array_agg(r.code ORDER BY r.code) FILTER (WHERE r.code IS NOT NULL), '{}') AS roles
    FROM tenant_members m
    JOIN users u ON u.id = m.user_id
    LEFT JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
    LEFT JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id`;

const ROLE_SELECT = `
  SELECT r.id, r.code, r.name, r.is_system AS "isSystem",
         coalesce(array_agg(rp.permission_code ORDER BY rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions
    FROM roles r
    LEFT JOIN role_permissions rp ON rp.tenant_id = r.tenant_id AND rp.role_id = r.id`;

@Injectable()
export class PgMembersRepository extends MembersRepository {
  list(tx: Tx): Promise<MemberView[]> {
    return queryMany(tx, memberRow, `${MEMBER_SELECT} GROUP BY m.id, u.id ORDER BY lower(u.email)`);
  }

  get(tx: Tx, membershipId: string): Promise<MemberView | undefined> {
    return queryOne(tx, memberRow, `${MEMBER_SELECT} WHERE m.id = $1 GROUP BY m.id, u.id`, [membershipId]);
  }

  listRoles(tx: Tx): Promise<RoleView[]> {
    return queryMany(tx, roleRow, `${ROLE_SELECT} GROUP BY r.id ORDER BY r.code`);
  }

  getRole(tx: Tx, roleId: string): Promise<RoleView | undefined> {
    return queryOne(tx, roleRow, `${ROLE_SELECT} WHERE r.id = $1 GROUP BY r.id`, [roleId]);
  }

  async lockRoleChanges(tx: Tx, tenantId: string): Promise<void> {
    await execute(tx, "SELECT pg_advisory_xact_lock(hashtextextended('roles:' || $1, 0))", [tenantId]);
  }

  async holdRoles(tx: Tx, tenantId: string): Promise<void> {
    await execute(tx, "SELECT pg_advisory_xact_lock_shared(hashtextextended('roles:' || $1, 0))", [tenantId]);
  }

  async lockMembership(tx: Tx, membershipId: string): Promise<boolean> {
    return (await execute(tx, 'SELECT id FROM tenant_members WHERE id = $1 FOR UPDATE', [membershipId])) === 1;
  }

  findRolesByCodes(tx: Tx, codes: string[]): Promise<{ id: string; code: string }[]> {
    return queryMany(tx, idCodeRow, 'SELECT id, code FROM roles WHERE code = ANY($1)', [codes]);
  }

  async roleCodesOf(tx: Tx, membershipId: string): Promise<string[]> {
    const rows = await queryMany(
      tx,
      codeRow,
      `SELECT r.code FROM tenant_member_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
        WHERE mr.membership_id = $1 ORDER BY r.code`,
      [membershipId],
    );
    return rows.map((r) => r.code);
  }

  async replaceRoles(tx: Tx, p: { tenantId: string; membershipId: string; roleIds: string[]; grantedBy: string }): Promise<void> {
    // The dedicated rows keep their granted_at and granted_by (ROL-23): only ordinary roles are replaced.
    await execute(
      tx,
      `DELETE FROM tenant_member_roles mr USING roles r
        WHERE mr.membership_id = $1 AND r.tenant_id = mr.tenant_id AND r.id = mr.role_id
          AND NOT (r.is_system AND r.code IN (SELECT role_code FROM dedicated_roles))`,
      [p.membershipId],
    );
    for (const roleId of p.roleIds) {
      await execute(tx, 'INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4)', [
        p.tenantId,
        p.membershipId,
        roleId,
        p.grantedBy,
      ]);
    }
  }

  async addRole(tx: Tx, p: { tenantId: string; membershipId: string; roleId: string; grantedBy: string }): Promise<void> {
    try {
      await execute(tx, 'INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4)', [p.tenantId, p.membershipId, p.roleId, p.grantedBy]);
    } catch (err) {
      // A second role of the same exclusive group, committed by someone else meanwhile (O-34): the unique index.
      if (pgError(err).code === '23505' && pgError(err).constraint === 'tenant_member_roles_one_per_exclusive_group') throw conflict('ROLE_CONFLICT');
      throw err;
    }
  }

  async removeRole(tx: Tx, membershipId: string, roleId: string): Promise<boolean> {
    const r = await queryOne(tx, z.object({ n: z.number().int() }), 'WITH d AS (DELETE FROM tenant_member_roles WHERE membership_id = $1 AND role_id = $2 RETURNING 1) SELECT count(*)::int AS n FROM d', [
      membershipId,
      roleId,
    ]);
    return (r?.n ?? 0) > 0;
  }

  async countActiveOwners(tx: Tx): Promise<number> {
    const r = await queryOne(
      tx,
      countRow,
      `SELECT count(*)::int AS n FROM tenant_member_roles mr
         JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
         JOIN tenant_members m ON m.tenant_id = mr.tenant_id AND m.id = mr.membership_id
        WHERE r.code = 'shop_owner' AND m.status = 'active'`,
    );
    return r?.n ?? 0;
  }
}
