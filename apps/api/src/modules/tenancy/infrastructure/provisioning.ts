/**
 * Platform (control-plane) operations. Run with the ADMIN connection by platform CLIs and tests
 * only — never reachable from the tenant API. A platform-operator API with its own auth and
 * break-glass flow is a Phase 6 item.
 */
import { hashPassword } from '../../../shared/infrastructure/security/password';

export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[]; rowCount: number | null }>;
}

export async function createUser(db: Queryable, u: { email: string; displayName: string; password: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3) RETURNING id',
    [u.email, u.displayName, await hashPassword(u.password)],
  );
  return rows[0]!.id;
}

export async function provisionTenant(db: Queryable, t: { slug: string; name: string; ownerUserId: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>('SELECT platform_provision_tenant($1, $2, $3) AS id', [t.slug, t.name, t.ownerUserId]);
  return rows[0]!.id;
}

export async function addMember(db: Queryable, m: { tenantId: string; userId: string; roleCodes: string[] }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2) RETURNING id',
    [m.tenantId, m.userId],
  );
  const membershipId = rows[0]!.id;
  const roles = await db.query(
    `INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id)
     SELECT $1, $2, r.id FROM roles r WHERE r.tenant_id = $1 AND r.code = ANY($3) RETURNING role_id`,
    [m.tenantId, membershipId, m.roleCodes],
  );
  if (roles.rowCount !== m.roleCodes.length) throw new Error(`unknown role in ${m.roleCodes.join(',')}`);
  await db.query(
    `INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data)
     VALUES ($1, NULL, 'membership.created', 'membership', $2, $3)`,
    [m.tenantId, membershipId, JSON.stringify({ roles: m.roleCodes, via: 'platform' })],
  );
  return membershipId;
}
