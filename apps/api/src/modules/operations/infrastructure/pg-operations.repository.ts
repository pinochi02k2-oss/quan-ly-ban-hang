import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { conflict, invalid } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import {
  OperationsRepository,
  OperatorAccess,
  type CurrentOperatorGrant, type OperatorAccessGrant,
  type OperatorShopView,
  type ServiceAuthorizationView,
  type ShopSummaryView,
} from '../application/ports';

const authorizationRow = z.object({
  id: z.string(),
  scopes: z.array(z.string()),
  status: z.enum(['active', 'revoked']),
  validFrom: z.date(),
  validUntil: z.date(),
  termsVersion: z.string(),
  grantedBy: z.string(),
  grantedAt: z.date(),
  revokedBy: z.string().nullable(),
  revokedAt: z.date().nullable(),
  grantReason: z.string().nullable(),
  revokeReason: z.string().nullable(),
  previousAuthorizationId: z.string().nullable(),
});
const AUTH_COLUMNS = `id, scopes, status, valid_from AS "validFrom", valid_until AS "validUntil", terms_version AS "termsVersion",
  granted_by AS "grantedBy", granted_at AS "grantedAt", revoked_by AS "revokedBy", revoked_at AS "revokedAt",
  grant_reason AS "grantReason", revoke_reason AS "revokeReason", previous_authorization_id AS "previousAuthorizationId"`;
const AUTH_SELECT = `SELECT ${AUTH_COLUMNS} FROM service_authorizations`;

const shopRow = z.object({
  tenantId: z.string(),
  slug: z.string(),
  name: z.string(),
  assignmentId: z.string(),
  operatorRole: z.string(),
  scopes: z.array(z.string()),
  validUntil: z.date().nullable(),
});
const summaryRow = z.object({ tenantId: z.string(), slug: z.string(), name: z.string(), activeMembers: z.number().int(), auditEvents24h: z.number().int() });
const grantRow = z.object({ assignment_id: z.string(), operator_role: z.string(), permissions: z.array(z.string()) });

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

@Injectable()
export class PgOperationsRepository extends OperationsRepository {
  async delegableScopes(tx: Tx): Promise<string[]> {
    return (await queryMany(tx, z.object({ c: z.string() }), 'SELECT permission_code AS c FROM delegable_scopes ORDER BY 1')).map((r) => r.c);
  }

  async createAuthorization(
    tx: Tx,
    p: { tenantId: string; scopes: string[]; validUntil: Date; termsVersion: string; grantedBy: string; reason: string; previousAuthorizationId: string | null },
  ): Promise<ServiceAuthorizationView> {
    const r = await queryOne(
      tx,
      authorizationRow,
      `WITH ins AS (
         INSERT INTO service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by, grant_reason, previous_authorization_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *)
       SELECT ${AUTH_COLUMNS} FROM ins`,
      [p.tenantId, p.scopes, p.validUntil, p.termsVersion, p.grantedBy, p.reason, p.previousAuthorizationId],
    );
    if (!r) throw new Error('authorization insert returned no row');
    return r;
  }

  listAuthorizations(tx: Tx): Promise<ServiceAuthorizationView[]> {
    return queryMany(tx, authorizationRow, `${AUTH_SELECT} ORDER BY granted_at DESC`);
  }

  getAuthorization(tx: Tx, id: string): Promise<ServiceAuthorizationView | undefined> {
    return queryOne(tx, authorizationRow, `${AUTH_SELECT} WHERE id = $1`, [id]);
  }

  revokeAuthorization(tx: Tx, id: string, revokedBy: string, reason: string): Promise<ServiceAuthorizationView | undefined> {
    return queryOne(
      tx,
      authorizationRow,
      `WITH u AS (
         UPDATE service_authorizations SET status = 'revoked', revoked_by = $2, revoked_at = now(), revoke_reason = $3
          WHERE id = $1 AND status = 'active' RETURNING *)
       SELECT ${AUTH_COLUMNS} FROM u`,
      [id, revokedBy, reason],
    );
  }

  async lockAuthorizations(tx: Tx, tenantId: string): Promise<void> {
    // The key the 0045 triggers take on every write: held from here, so the predecessor read next cannot go stale.
    await execute(tx, "SELECT pg_advisory_xact_lock(hashtextextended('svc-auth:' || $1::uuid::text, 0))", [tenantId]);
  }

  async latestEndedAuthorization(tx: Tx): Promise<string | undefined> {
    return (
      await queryOne(
        tx,
        z.object({ id: z.string() }),
        `SELECT id FROM service_authorizations WHERE status = 'revoked' OR valid_until <= now()
          ORDER BY coalesce(revoked_at, valid_until) DESC, id DESC LIMIT 1`,
      )
    )?.id;
  }

  async isPlatformTenant(tx: Tx, tenantId: string): Promise<boolean> {
    const r = await queryOne(tx, z.object({ kind: z.string() }), 'SELECT kind FROM tenants WHERE id = $1', [tenantId]);
    return r?.kind === 'platform';
  }

  async isOperationsAdmin(tx: Tx, userId: string): Promise<boolean> {
    const r = await queryOne(tx, z.object({ a: z.boolean() }), "SELECT is_operations_admin AS a FROM platform_operators WHERE user_id = $1 AND status = 'active'", [userId]);
    return r?.a === true;
  }

  async createAssignment(
    tx: Tx,
    p: { tenantId: string; operatorUserId: string; operatorRole: string; serviceAuthorizationId: string; validUntil: Date | null; assignedBy: string },
  ): Promise<{ id: string }> {
    try {
      const r = await queryOne(
        tx,
        z.object({ id: z.string() }),
        `INSERT INTO operator_assignments (tenant_id, operator_user_id, operator_role, service_authorization_id, valid_until, assigned_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [p.tenantId, p.operatorUserId, p.operatorRole, p.serviceAuthorizationId, p.validUntil, p.assignedBy],
      );
      if (!r) throw new Error('assignment insert returned no row');
      return r;
    } catch (err) {
      if (pgCode(err) === '23503') throw invalid('UNKNOWN_OPERATOR_OR_ROLE');
      if (pgCode(err) === '23505') throw conflict('OPERATOR_ALREADY_ASSIGNED');
      throw err;
    }
  }

  operatorShops(tx: Tx): Promise<OperatorShopView[]> {
    return queryMany(
      tx,
      shopRow,
      `SELECT tenant_id AS "tenantId", slug, name, assignment_id AS "assignmentId", operator_role AS "operatorRole", scopes,
              valid_until AS "validUntil" FROM ops_operator_shops()`,
    );
  }

  shopSummaries(tx: Tx): Promise<ShopSummaryView[]> {
    return queryMany(
      tx,
      summaryRow,
      `SELECT tenant_id AS "tenantId", slug, name, active_members AS "activeMembers", audit_events_24h AS "auditEvents24h" FROM ops_shop_summaries()`,
    );
  }
}

@Injectable()
export class PgOperatorAccess extends OperatorAccess {
  async resolve(tx: Tx, p: { userId: string; homeTenantId: string; targetTenantId: string }): Promise<OperatorAccessGrant | undefined> {
    const r = await queryOne(tx, grantRow, 'SELECT * FROM auth_operator_access($1, $2, $3)', [p.userId, p.homeTenantId, p.targetTenantId]);
    return r && { assignmentId: r.assignment_id, operatorRole: r.operator_role, permissions: r.permissions };
  }

  async resolveCurrentUser(tx: Tx, targetTenantId: string): Promise<CurrentOperatorGrant | undefined> {
    const r = await queryOne(tx, grantRow.extend({ user_status: z.string(), totp_enabled: z.boolean() }), 'SELECT * FROM replay_operator_access($1)', [targetTenantId]);
    return r && { assignmentId: r.assignment_id, operatorRole: r.operator_role, permissions: r.permissions, userStatus: r.user_status, totpEnabled: r.totp_enabled };
  }
}
