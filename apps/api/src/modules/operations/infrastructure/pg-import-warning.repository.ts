import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ImportWarningRepository, type ImportWarningView, type WarningCause, type WarningEnd } from '../application/import-warning';

const WAITS = "r.status = 'MANUAL_SUBMITTING'";

@Injectable()
export class PgImportWarningRepository extends ImportWarningRepository {
  async lockAuthorizationsShared(tx: Tx, tenantId: string): Promise<void> {
    // The key of the 0045 triggers, as in the import of the result file.
    await execute(tx, "SELECT pg_advisory_xact_lock_shared(hashtextextended('svc-auth:' || $1::uuid::text, 0))", [tenantId]);
  }

  async tryLockAuthorizationsShared(tx: Tx, tenantId: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), "SELECT pg_try_advisory_xact_lock_shared(hashtextextended('svc-auth:' || $1::uuid::text, 0)) AS ok", [tenantId]))?.ok ?? false;
  }

  openWarning(tx: Tx) {
    return queryOne(tx, z.object({ id: z.string(), cause: z.enum(['IMPORT_REFUSED', 'AUTHORIZATION_GRANTED']), openedAt: z.date() }), 'SELECT id, cause, opened_at AS "openedAt" FROM import_block_warnings WHERE ended_at IS NULL');
  }

  async lockOpenWarning(tx: Tx): Promise<string | undefined> {
    return (await queryOne(tx, z.object({ id: z.string() }), 'SELECT id FROM import_block_warnings WHERE ended_at IS NULL FOR UPDATE'))?.id;
  }

  async countWaiting(tx: Tx): Promise<number> {
    return (await queryOne(tx, z.object({ n: z.number().int() }), `SELECT count(*)::int AS n FROM carrier_batch_results r WHERE ${WAITS}`))?.n ?? 0;
  }

  async blockedUntil(tx: Tx): Promise<Date | null> {
    const r = await queryOne(
      tx,
      z.object({ until: z.date().nullable() }),
      "SELECT max(valid_until) AS until FROM service_authorizations WHERE status = 'active' AND valid_until > clock_timestamp() AND 'shipments.dispatch' = ANY (scopes)",
    );
    return r?.until ?? null;
  }

  async waitingVersions(tx: Tx, limit: number): Promise<{ count: number; versions: ImportWarningView['versions'] }> {
    const rows = await queryMany(
      tx,
      z.object({ batchId: z.string(), versionId: z.string(), versionNo: z.number().int(), waiting: z.number().int(), startedAt: z.date(), count: z.number().int() }),
      `SELECT v.batch_id AS "batchId", v.id AS "versionId", v.version_no AS "versionNo", count(*)::int AS waiting, min(r.created_at) AS "startedAt", (count(*) OVER ())::int AS count
         FROM carrier_batch_results r JOIN order_export_versions v ON v.tenant_id = r.tenant_id AND v.id = r.version_id
        WHERE ${WAITS} GROUP BY v.batch_id, v.id, v.version_no ORDER BY min(r.created_at), v.id LIMIT $1`,
      [limit],
    );
    return { count: rows[0]?.count ?? 0, versions: rows.map(({ batchId, versionId, versionNo, waiting, startedAt }) => ({ batchId, versionId, versionNo, waiting, startedAt })) };
  }

  async insert(tx: Tx, tenantId: string, cause: WarningCause): Promise<string | undefined> {
    return (
      await queryOne(tx, z.object({ id: z.string() }), 'INSERT INTO import_block_warnings (tenant_id, cause) VALUES ($1, $2) ON CONFLICT (tenant_id) WHERE ended_at IS NULL DO NOTHING RETURNING id', [tenantId, cause])
    )?.id;
  }

  async end(tx: Tx, id: string, reason: WarningEnd): Promise<void> {
    await execute(tx, 'UPDATE import_block_warnings SET ended_at = clock_timestamp(), end_reason = $2 WHERE id = $1', [id, reason]);
  }

  async isOwnerOrManager(tx: Tx, membershipId: string): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ ok: z.boolean() }),
      `SELECT EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles ro ON ro.tenant_id = mr.tenant_id AND ro.id = mr.role_id
                       WHERE mr.membership_id = $1 AND ro.code IN ('shop_owner', 'shop_manager')) AS ok`,
      [membershipId],
    );
    return r?.ok ?? false;
  }
}
