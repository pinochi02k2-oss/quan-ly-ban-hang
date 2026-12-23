import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { isPermission } from '../../../shared/domain/permissions';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryOne } from '../../../shared/infrastructure/db/sql';
import { IdentityRepository, type LoginMembership, type LoginUser, type MeProfile, type RequestState } from '../application/ports';

const loginUserRow = z.object({ user_id: z.string(), password_hash: z.string(), totp_enabled: z.boolean(), status: z.string() });
const membershipRow = z.object({ tenant_id: z.string(), membership_id: z.string(), requires_2fa: z.boolean() });
const stateRow = z.object({
  membership_status: z.string(),
  tenant_status: z.string(),
  user_status: z.string(),
  totp_enabled: z.boolean(),
  permissions: z.array(z.string()),
  privileged: z.boolean(),
});
const secretRow = z.object({ secret: z.string().nullable() });
const emailRow = z.object({ email: z.string() });
const profileRow = z.object({
  userId: z.string(),
  email: z.string(),
  displayName: z.string(),
  totpEnabled: z.boolean(),
  tenantId: z.string(),
  tenantSlug: z.string(),
  tenantName: z.string(),
});

@Injectable()
export class PgIdentityRepository extends IdentityRepository {
  async findUserForLogin(tx: Tx, email: string): Promise<LoginUser | undefined> {
    const r = await queryOne(tx, loginUserRow, 'SELECT * FROM auth_find_user_by_email($1)', [email]);
    return r && { userId: r.user_id, passwordHash: r.password_hash, totpEnabled: r.totp_enabled, status: r.status };
  }

  async findMembershipForLogin(tx: Tx, userId: string, tenantSlug: string): Promise<LoginMembership | undefined> {
    const r = await queryOne(tx, membershipRow, 'SELECT * FROM auth_find_membership($1, $2)', [userId, tenantSlug]);
    return r && { tenantId: r.tenant_id, membershipId: r.membership_id, requires2fa: r.requires_2fa };
  }

  async loadRequestState(tx: Tx, membershipId: string, userId: string): Promise<RequestState | undefined> {
    const r = await queryOne(
      tx,
      stateRow,
      `SELECT m.status AS membership_status, t.status AS tenant_status, u.status AS user_status, u.totp_enabled,
              coalesce(array_agg(DISTINCT rp.permission_code) FILTER (WHERE rp.permission_code IS NOT NULL), '{}') AS permissions,
              coalesce(bool_or(p.is_privileged), false) AS privileged
         FROM tenant_members m
         JOIN tenants t ON t.id = m.tenant_id
         JOIN users u ON u.id = m.user_id
         LEFT JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
         LEFT JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
         LEFT JOIN permissions p ON p.code = rp.permission_code
        WHERE m.id = $1 AND m.user_id = $2
        GROUP BY m.status, t.status, u.status, u.totp_enabled`,
      [membershipId, userId],
    );
    return (
      r && {
        membershipStatus: r.membership_status,
        tenantStatus: r.tenant_status,
        userStatus: r.user_status,
        totpEnabled: r.totp_enabled,
        permissions: r.permissions.filter(isPermission),
        privileged: r.privileged,
      }
    );
  }

  async findMembershipOf(tx: Tx, userId: string): Promise<string | undefined> {
    const r = await queryOne(tx, z.object({ id: z.string() }), 'SELECT id FROM tenant_members WHERE user_id = $1', [userId]);
    return r?.id;
  }

  async getSealedTotpSecret(tx: Tx, userId: string): Promise<string | null> {
    const r = await queryOne(tx, secretRow, 'SELECT auth_user_totp_secret($1) AS secret', [userId]);
    return r?.secret ?? null;
  }

  async storePendingTotpSecret(tx: Tx, userId: string, sealed: string): Promise<void> {
    await execute(tx, 'UPDATE users SET totp_secret_enc = $2, totp_last_used_step = NULL WHERE id = $1 AND NOT totp_enabled', [userId, sealed]);
  }

  async consumeTotpStep(tx: Tx, userId: string, step: number, enable: boolean): Promise<boolean> {
    const n = await execute(
      tx,
      `UPDATE users SET totp_last_used_step = $2, totp_enabled = (totp_enabled OR $3)
        WHERE id = $1 AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)`,
      [userId, step, enable],
    );
    return n === 1;
  }

  async getEmail(tx: Tx, userId: string): Promise<string> {
    const r = await queryOne(tx, emailRow, 'SELECT email FROM users WHERE id = $1', [userId]);
    if (!r) throw new Error('user not visible');
    return r.email;
  }

  async getProfile(tx: Tx, userId: string, tenantId: string): Promise<MeProfile> {
    const r = await queryOne(
      tx,
      profileRow,
      `SELECT u.id AS "userId", u.email, u.display_name AS "displayName", u.totp_enabled AS "totpEnabled",
              t.id AS "tenantId", t.slug AS "tenantSlug", t.name AS "tenantName"
         FROM users u, tenants t WHERE u.id = $1 AND t.id = $2`,
      [userId, tenantId],
    );
    if (!r) throw new Error('profile not visible');
    return r;
  }
}
