import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { FileBStartRepository, type LiveOrderRow } from '../application/file-b-start-ports';
import { FILE_B_BASE_ROLES, FILE_B_CONFLICTING_ROLES, FILE_B_SUBMITTER_ROLE } from '../domain/file-b-start';

/** A membership holds one of the role codes $n (tenant_member_roles joined to roles, as `roleCodesOf` reads them). */
const holds = (codes: string) =>
  `EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id WHERE mr.membership_id = m.id AND r.code = ANY(${codes}))`;

@Injectable()
export class PgFileBStartRepository extends FileBStartRepository {
  async lockRolesShared(tx: Tx, tenantId: string): Promise<void> {
    // The exact key of PgMembersRepository.lockRoleChanges (the same text), in shared mode.
    await execute(tx, "SELECT pg_advisory_xact_lock_shared(hashtextextended('roles:' || $1, 0))", [tenantId]);
  }

  async rolesOf(tx: Tx, membershipId: string): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ code: z.string() }),
      'SELECT r.code FROM tenant_member_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id WHERE mr.membership_id = $1 ORDER BY r.code',
      [membershipId],
    );
    return rows.map((r) => r.code);
  }

  async starterRefusal(tx: Tx, tenantId: string, versionId: string, userId: string): Promise<string | null> {
    return (await queryOne(tx, z.object({ r: z.string().nullable() }), 'SELECT file_b_starter_refusal($1, $2, $3) AS r', [tenantId, versionId, userId]))?.r ?? null;
  }

  async anotherEligibleStarter(tx: Tx, tenantId: string, versionId: string, userId: string): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ ok: z.boolean() }),
      `SELECT EXISTS (
         SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
          WHERE m.tenant_id = $1 AND m.user_id <> $3 AND m.status = 'active' AND u.status = 'active' AND u.totp_enabled
            AND ${holds('$4::text[]')} AND ${holds('$5::text[]')} AND NOT ${holds('$6::text[]')}
            AND NOT EXISTS (SELECT 1 FROM operator_assignments a WHERE a.operator_user_id = m.user_id AND a.status = 'active' AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp()))
            AND file_b_starter_refusal($1, $2, m.user_id) IS NULL) AS ok`,
      [tenantId, versionId, userId, [FILE_B_SUBMITTER_ROLE], [...FILE_B_BASE_ROLES], [...FILE_B_CONFLICTING_ROLES]],
    );
    return r?.ok ?? false;
  }

  liveRowsOfOrders(tx: Tx, orderIds: readonly string[]): Promise<LiveOrderRow[]> {
    return queryMany(
      tx,
      z.object({ orderId: z.string(), resultId: z.string(), versionId: z.string(), source: z.string(), status: z.string() }),
      `SELECT order_id AS "orderId", id AS "resultId", version_id AS "versionId", source, status
         FROM carrier_batch_results WHERE order_id = ANY($1::uuid[]) AND status <> 'FAILED_FINAL'
       UNION ALL
       SELECT order_id, id, version_id, 'LATE_WAYBILL_ADOPTION', 'ADOPTED' FROM late_waybill_adoptions WHERE order_id = ANY($1::uuid[])
       ORDER BY 2`,
      [[...orderIds]],
    );
  }
}
