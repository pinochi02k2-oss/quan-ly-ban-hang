import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ExportRepository, LIVE_STATUSES, type BatchRow, type StoredItem, type VersionEventRow, type VersionRow, type VersionStatus } from '../application/ports';

const status = z.enum(['GENERATED', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'SUBMITTING', 'SUBMITTED', 'PARTIALLY_SUBMITTED', 'STALE', 'SUPERSEDED']);
const batchRow: z.ZodType<BatchRow> = z.object({ id: z.string(), livestreamId: z.string(), runId: z.string(), currentVersionId: z.string().nullable(), createdAt: z.date() });
const versionRow: z.ZodType<VersionRow> = z.object({
  id: z.string(),
  batchId: z.string(),
  versionNo: z.number().int(),
  status,
  contentHash: z.string(),
  calcVersion: z.string(),
  orderCount: z.number().int(),
  orderIds: z.array(z.string()),
  isSimulated: z.boolean(),
  generatedBy: z.string().nullable(),
  generatedAt: z.date(),
});
const itemRow: z.ZodType<StoredItem> = z.object({
  id: z.string(),
  position: z.number().int(),
  orderId: z.string(),
  orderVersion: z.number().int(),
  orderRef: z.string(),
  merchandiseTotal: z.string(),
  verifiedDeposits: z.string(),
  netVerifiedPaid: z.string(),
  outstandingMerchandise: z.string(),
  finalCod: z.string(),
  paymentStatus: z.string(),
  blocksSubmission: z.boolean(),
  calcVersion: z.string(),
  addressResult: z.enum(['VALID', 'NEEDS_REVIEW', 'INVALID']),
  exceptionCodes: z.array(z.string()),
  reasonCodes: z.array(z.string()),
  rowEnc: z.string(),
  itemHash: z.string(),
});
const eventRow: z.ZodType<VersionEventRow> = z.object({ fromStatus: z.string().nullable(), toStatus: z.string(), reason: z.string(), actorUserId: z.string().nullable(), createdAt: z.date() });

const BATCH_SELECT = 'SELECT id, livestream_id AS "livestreamId", run_id AS "runId", current_version_id AS "currentVersionId", created_at AS "createdAt" FROM order_export_batches';
const VERSION_COLUMNS = `v.id, v.batch_id AS "batchId", v.version_no AS "versionNo", v.status, v.content_hash AS "contentHash", v.calc_version AS "calcVersion",
  v.order_count AS "orderCount", v.order_ids::text[] AS "orderIds", v.is_simulated AS "isSimulated", v.generated_by AS "generatedBy", v.generated_at AS "generatedAt"`;
const ITEM_SELECT = `SELECT id, position, order_id AS "orderId", order_version AS "orderVersion", order_ref AS "orderRef", merchandise_total::text AS "merchandiseTotal",
  verified_deposits::text AS "verifiedDeposits", net_verified_paid::text AS "netVerifiedPaid", outstanding_merchandise::text AS "outstandingMerchandise",
  final_cod::text AS "finalCod", payment_status AS "paymentStatus", blocks_submission AS "blocksSubmission", calc_version AS "calcVersion",
  address_result AS "addressResult", exception_codes AS "exceptionCodes", reason_codes AS "reasonCodes", row_enc AS "rowEnc", item_hash AS "itemHash"
  FROM order_export_items`;
const idRow = z.object({ id: z.string() });

@Injectable()
export class PgExportRepository extends ExportRepository {
  async createBatch(tx: Tx, p: { tenantId: string; livestreamId: string; runId: string }): Promise<string | undefined> {
    return (
      await queryOne(tx, idRow, 'INSERT INTO order_export_batches (tenant_id, livestream_id, run_id) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, run_id) DO NOTHING RETURNING id', [
        p.tenantId,
        p.livestreamId,
        p.runId,
      ])
    )?.id;
  }

  batchForRun(tx: Tx, runId: string): Promise<BatchRow | undefined> {
    return queryOne(tx, batchRow, `${BATCH_SELECT} WHERE run_id = $1`, [runId]);
  }

  getBatch(tx: Tx, id: string, lock = false): Promise<BatchRow | undefined> {
    return queryOne(tx, batchRow, `${BATCH_SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  listBatches(tx: Tx, livestreamId: string): Promise<BatchRow[]> {
    return queryMany(tx, batchRow, `${BATCH_SELECT} WHERE livestream_id = $1 ORDER BY created_at DESC, id`, [livestreamId]);
  }

  async setCurrentVersion(tx: Tx, batchId: string, versionId: string): Promise<void> {
    await execute(tx, 'UPDATE order_export_batches SET current_version_id = $2 WHERE id = $1', [batchId, versionId]);
  }

  async nextVersionNo(tx: Tx, batchId: string): Promise<number> {
    return (await queryOne(tx, z.object({ n: z.number().int() }), 'SELECT coalesce(max(version_no), 0)::int + 1 AS n FROM order_export_versions WHERE batch_id = $1', [batchId]))?.n ?? 1;
  }

  async insertVersion(tx: Tx, v: Omit<VersionRow, 'id' | 'generatedAt' | 'status'> & { tenantId: string }): Promise<string> {
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids, is_simulated, generated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9) RETURNING id`,
      [v.tenantId, v.batchId, v.versionNo, v.contentHash, v.calcVersion, v.orderCount, v.orderIds, v.isSimulated, v.generatedBy],
    );
    if (!r) throw new Error('version insert returned no id');
    return r.id;
  }

  async insertItems(tx: Tx, tenantId: string, versionId: string, items: Omit<StoredItem, 'id'>[]): Promise<void> {
    for (const i of items) {
      await execute(
        tx,
        `INSERT INTO order_export_items (tenant_id, version_id, position, order_id, order_version, order_ref, merchandise_total, verified_deposits,
                                         net_verified_paid, outstanding_merchandise, final_cod, payment_status, blocks_submission, calc_version,
                                         address_result, exception_codes, reason_codes, ship_province_code, row_enc, item_hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric, $12, $13, $14, $15, $16, $17, NULL, $18, $19)`,
        [
          tenantId,
          versionId,
          i.position,
          i.orderId,
          i.orderVersion,
          i.orderRef,
          i.merchandiseTotal,
          i.verifiedDeposits,
          i.netVerifiedPaid,
          i.outstandingMerchandise,
          i.finalCod,
          i.paymentStatus,
          i.blocksSubmission,
          i.calcVersion,
          i.addressResult,
          i.exceptionCodes,
          i.reasonCodes,
          i.rowEnc,
          i.itemHash,
        ],
      );
    }
  }

  getVersion(tx: Tx, id: string, lock = false): Promise<VersionRow | undefined> {
    return queryOne(tx, versionRow, `SELECT ${VERSION_COLUMNS} FROM order_export_versions v WHERE v.id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  versionsOf(tx: Tx, batchId: string): Promise<VersionRow[]> {
    return queryMany(tx, versionRow, `SELECT ${VERSION_COLUMNS} FROM order_export_versions v WHERE v.batch_id = $1 ORDER BY v.version_no DESC`, [batchId]);
  }

  itemsOf(tx: Tx, versionId: string): Promise<StoredItem[]> {
    return queryMany(tx, itemRow, `${ITEM_SELECT} WHERE version_id = $1 ORDER BY position`, [versionId]);
  }

  async setStatus(tx: Tx, versionId: string, s: VersionStatus): Promise<void> {
    await execute(tx, 'UPDATE order_export_versions SET status = $2 WHERE id = $1', [versionId, s]);
  }

  async addEvent(tx: Tx, e: { tenantId: string; versionId: string; fromStatus: string | null; toStatus: string; reason: string; actorUserId: string | null }): Promise<void> {
    await execute(tx, 'INSERT INTO order_export_version_events (tenant_id, version_id, from_status, to_status, reason, actor_user_id) VALUES ($1, $2, $3, $4, $5, $6)', [
      e.tenantId,
      e.versionId,
      e.fromStatus,
      e.toStatus,
      e.reason.slice(0, 500),
      e.actorUserId,
    ]);
  }

  eventsOf(tx: Tx, versionId: string): Promise<VersionEventRow[]> {
    return queryMany(
      tx,
      eventRow,
      'SELECT from_status AS "fromStatus", to_status AS "toStatus", reason, actor_user_id AS "actorUserId", created_at AS "createdAt" FROM order_export_version_events WHERE version_id = $1 ORDER BY created_at, id',
      [versionId],
    );
  }

  liveCurrentVersions(tx: Tx, livestreamId?: string): Promise<(VersionRow & { livestreamId: string })[]> {
    return queryMany(
      tx,
      z.intersection(versionRow, z.object({ livestreamId: z.string() })),
      `SELECT ${VERSION_COLUMNS}, b.livestream_id AS "livestreamId"
         FROM order_export_batches b JOIN order_export_versions v ON v.tenant_id = b.tenant_id AND v.id = b.current_version_id
        WHERE v.status = ANY($1::text[]) AND ($2::uuid IS NULL OR b.livestream_id = $2)
        ORDER BY b.created_at, b.id`,
      [LIVE_STATUSES, livestreamId ?? null],
    );
  }

  async livestreamOfOrder(tx: Tx, orderId: string): Promise<string | null> {
    return (await queryOne(tx, z.object({ l: z.string().nullable() }), 'SELECT livestream_id AS l FROM orders WHERE id = $1', [orderId]))?.l ?? null;
  }

  async livestreamExists(tx: Tx, livestreamId: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), 'SELECT EXISTS (SELECT 1 FROM livestreams WHERE id = $1) AS ok', [livestreamId]))?.ok ?? false;
  }

  async livestreamIsSimulated(tx: Tx, livestreamId: string): Promise<boolean> {
    return (
      (await queryOne(tx, z.object({ s: z.boolean() }), 'SELECT s.is_simulated AS s FROM livestreams l JOIN social_accounts s ON s.tenant_id = l.tenant_id AND s.id = l.social_account_id WHERE l.id = $1', [livestreamId]))
        ?.s ?? false
    );
  }
}
