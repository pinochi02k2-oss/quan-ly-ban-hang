import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { carrierLockedSql, contentLockedSql } from '../../../shared/infrastructure/db/carrier-locked';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ExportRepository, LIVE_STATUSES, type BatchRow, type BatchSummary, type ExportFileRow, type StoredItem, type VersionEventRow, type VersionRow, type VersionStatus, type WaitingOrder } from '../application/ports';
import type { CarrierTemplate, ExportContext } from '../domain/workbooks';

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
  submissionChannel: z.enum(['API', 'FILE_B']).nullable(),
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
const waitingRow: z.ZodType<WaitingOrder> = z.object({
  livestreamId: z.string(),
  livestreamTitle: z.string(),
  endedAt: z.date(),
  inTheMaking: z.boolean(),
  orderId: z.string(),
  missing: z.array(z.enum(['ADDRESS', 'GOODS', 'STOCK', 'MONEY'])),
});
const eventRow: z.ZodType<VersionEventRow> = z.object({ fromStatus: z.string().nullable(), toStatus: z.string(), reason: z.string(), actorUserId: z.string().nullable(), createdAt: z.date() });

const BATCH_SELECT = 'SELECT id, livestream_id AS "livestreamId", run_id AS "runId", current_version_id AS "currentVersionId", created_at AS "createdAt" FROM order_export_batches';
const VERSION_COLUMNS = `v.id, v.batch_id AS "batchId", v.version_no AS "versionNo", v.status, v.content_hash AS "contentHash", v.calc_version AS "calcVersion",
  v.order_count AS "orderCount", v.order_ids::text[] AS "orderIds", v.is_simulated AS "isSimulated", v.generated_by AS "generatedBy", v.generated_at AS "generatedAt",
  v.submission_channel AS "submissionChannel"`;
const ITEM_SELECT = `SELECT id, position, order_id AS "orderId", order_version AS "orderVersion", order_ref AS "orderRef", merchandise_total::text AS "merchandiseTotal",
  verified_deposits::text AS "verifiedDeposits", net_verified_paid::text AS "netVerifiedPaid", outstanding_merchandise::text AS "outstandingMerchandise",
  final_cod::text AS "finalCod", payment_status AS "paymentStatus", blocks_submission AS "blocksSubmission", calc_version AS "calcVersion",
  address_result AS "addressResult", exception_codes AS "exceptionCodes", reason_codes AS "reasonCodes", row_enc AS "rowEnc", item_hash AS "itemHash"
  FROM order_export_items`;
const idRow = z.object({ id: z.string() });

const CARRIER_FIELDS = ['orderRef', 'customerName', 'phone', 'addressLine', 'wardName', 'provinceName', 'productsText', 'totalQuantity', 'finalCod', 'merchandiseTotal', 'deliveryNotes'] as const;
/** carrier_templates.definition, validated: a malformed published template fails loudly, never silently. */
const definition = z.object({
  sheetName: z.string().min(1).max(31),
  codMax: z.string().regex(/^\d{1,19}$/),
  columns: z.array(z.object({ header: z.string().min(1), field: z.enum(CARRIER_FIELDS), required: z.boolean(), maxLength: z.number().int().positive().optional() })).min(1),
});
const templateRow = z.object({ templateId: z.string(), version: z.number().int(), carrierCode: z.string(), readiness: z.enum(['NOT_VERIFIED', 'VERIFIED']), definition: z.unknown() });
const fileRow: z.ZodType<ExportFileRow> = z.object({
  id: z.string(),
  versionId: z.string(),
  kind: z.enum(['SHOP_SUMMARY', 'CARRIER_IMPORT']),
  carrierCode: z.string().nullable(),
  templateId: z.string().nullable(),
  templateVersion: z.number().int().nullable(),
  storageKey: z.string(),
  sha256: z.string(),
  byteSize: z.number().int(),
  rowCount: z.number().int(),
  excludedCount: z.number().int(),
  generatedAt: z.date(),
});
const FILE_SELECT = `SELECT id, version_id AS "versionId", kind, carrier_code AS "carrierCode", template_id AS "templateId", template_version AS "templateVersion",
  storage_key AS "storageKey", sha256, byte_size AS "byteSize", row_count AS "rowCount", excluded_count AS "excludedCount", generated_at AS "generatedAt" FROM export_files`;

/** Whether a version of this livestream was asked for less than an hour ago and is not there yet. */
const inTheMakingSql = (tenant: string, livestream: string) => `EXISTS (
  SELECT 1 FROM consolidation_runs r
   WHERE r.tenant_id = ${tenant} AND r.livestream_id = ${livestream} AND r.status = 'COMPLETED' AND r.completed_at > now() - interval '1 hour'
     AND NOT EXISTS (SELECT 1 FROM order_export_batches made WHERE made.tenant_id = r.tenant_id AND made.run_id = r.id))`;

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

  batchInbox(tx: Tx, p: { statuses: VersionStatus[] | null; limit: number }): Promise<BatchSummary[]> {
    return queryMany(
      tx,
      z.object({
        id: z.string(),
        livestreamId: z.string(),
        runId: z.string(),
        currentVersionId: z.string().nullable(),
        createdAt: z.date(),
        livestreamTitle: z.string(),
        versionNo: z.number().int().nullable(),
        versionStatus: status.nullable(),
        orderCount: z.number().int().nullable(),
      }),
      `SELECT b.id, b.livestream_id AS "livestreamId", b.run_id AS "runId", b.current_version_id AS "currentVersionId", b.created_at AS "createdAt",
              l.title AS "livestreamTitle", v.version_no AS "versionNo", v.status AS "versionStatus", v.order_count AS "orderCount"
         FROM order_export_batches b
         JOIN livestreams l ON l.tenant_id = b.tenant_id AND l.id = b.livestream_id
         LEFT JOIN order_export_versions v ON v.tenant_id = b.tenant_id AND v.id = b.current_version_id
        WHERE ($1::text[] IS NULL OR v.status = ANY($1::text[]))
        ORDER BY b.created_at DESC, b.id LIMIT $2`,
      [p.statuses, p.limit],
    );
  }

  async setCurrentVersion(tx: Tx, batchId: string, versionId: string): Promise<void> {
    await execute(tx, 'UPDATE order_export_batches SET current_version_id = $2 WHERE id = $1', [batchId, versionId]);
  }

  async nextVersionNo(tx: Tx, batchId: string): Promise<number> {
    return (await queryOne(tx, z.object({ n: z.number().int() }), 'SELECT coalesce(max(version_no), 0)::int + 1 AS n FROM order_export_versions WHERE batch_id = $1', [batchId]))?.n ?? 1;
  }

  async insertVersion(tx: Tx, v: Omit<VersionRow, 'id' | 'generatedAt' | 'status' | 'submissionChannel'> & { tenantId: string }): Promise<string> {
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

  getItem(tx: Tx, id: string): Promise<StoredItem | undefined> {
    return queryOne(tx, itemRow, `${ITEM_SELECT} WHERE id = $1`, [id]);
  }

  async setSubmissionChannel(tx: Tx, versionId: string, channel: 'API' | 'FILE_B'): Promise<void> {
    await execute(tx, 'UPDATE order_export_versions SET submission_channel = $2 WHERE id = $1 AND submission_channel IS NULL', [versionId, channel]);
  }

  async versionHasResultsOfSource(tx: Tx, versionId: string, source: 'API' | 'MANUAL_IMPORT'): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), 'SELECT EXISTS (SELECT 1 FROM carrier_batch_results WHERE version_id = $1 AND source = $2) AS ok', [versionId, source]))?.ok ?? false;
  }

  async lockOrders(tx: Tx, orderIds: readonly string[]): Promise<void> {
    await execute(tx, 'SELECT 1 FROM orders WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[...orderIds]]);
  }

  async lockOrderShared(tx: Tx, orderId: string): Promise<void> {
    await execute(tx, 'SELECT 1 FROM orders WHERE id = $1 FOR SHARE', [orderId]);
  }

  /** True when the order exists in this tenant (RLS) and is now locked. */
  async lockOrderExclusive(tx: Tx, orderId: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ one: z.number() }), 'SELECT 1 AS one FROM orders WHERE id = $1 FOR UPDATE', [orderId])) !== undefined;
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

  async carrierLockedOrders(tx: Tx, orderIds: string[], exceptVersionId: string | null): Promise<Set<string>> {
    const rows = await queryMany(
      tx,
      z.object({ id: z.string() }),
      carrierLockedSql('$1::uuid[]', '($2::uuid IS NULL OR version_id <> $2)'),
      [orderIds, exceptVersionId],
    );
    return new Set(rows.map((r) => r.id));
  }

  /**
   * One statement, because the worker makes a version without the lock on the livestream: between two reads a run could get its version.
   * The next consolidation fills the waiting lines of drafts only, so a confirmed order keeps on lacking its stock.
   */
  waitingOrders(tx: Tx, livestreamId?: string): Promise<WaitingOrder[]> {
    return queryMany(
      tx,
      waitingRow,
      `WITH live AS (
         SELECT l.* FROM livestreams l
          WHERE l.status = 'ENDED' AND ($1::uuid IS NULL OR l.id = $1)
            AND EXISTS (SELECT 1 FROM order_export_batches b WHERE b.tenant_id = l.tenant_id AND b.livestream_id = l.id)
            AND NOT EXISTS (SELECT 1 FROM order_export_batches b JOIN order_export_versions v ON v.tenant_id = b.tenant_id AND v.id = b.current_version_id
                             WHERE b.tenant_id = l.tenant_id AND b.livestream_id = l.id AND v.status = ANY($2::text[]))
       ), open_orders AS (
         SELECT o.*, live.title, live.ended_at FROM orders o JOIN live ON live.tenant_id = o.tenant_id AND live.id = o.livestream_id
          WHERE o.status IN ('DRAFT', 'CONFIRMED') AND o.created_at > now() - interval '60 days'
       )
       SELECT o.livestream_id AS "livestreamId", o.title AS "livestreamTitle", o.ended_at AS "endedAt", o.id AS "orderId", m.missing,
              ${inTheMakingSql('o.tenant_id', 'o.livestream_id')} AS "inTheMaking"
         FROM open_orders o
         LEFT JOIN order_payment_summaries s ON s.tenant_id = o.tenant_id AND s.order_id = o.id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(i.lines), 0) AS lines, count(*) FILTER (WHERE i.waiting > 0 AND (o.status <> 'DRAFT' OR v.sellable_qty < i.waiting)) AS short
            FROM (SELECT variant_id, count(*) AS lines, sum(quantity) FILTER (WHERE status = 'WAITLISTED') AS waiting
                    FROM order_items WHERE tenant_id = o.tenant_id AND order_id = o.id AND status <> 'REMOVED' GROUP BY variant_id) i
            JOIN product_variants v ON v.tenant_id = o.tenant_id AND v.id = i.variant_id
        ) l
        CROSS JOIN LATERAL (
          SELECT array_remove(ARRAY[CASE WHEN o.ship_address_enc IS NULL THEN 'ADDRESS' END, CASE WHEN l.lines = 0 THEN 'GOODS' END,
                                    CASE WHEN l.short > 0 THEN 'STOCK' END, CASE WHEN s.blocks_submission THEN 'MONEY' END], NULL) AS missing
        ) m
        WHERE o.id NOT IN (${contentLockedSql('ARRAY(SELECT id FROM open_orders)')})
          AND (cardinality(m.missing) = 0
               OR NOT EXISTS (SELECT 1 FROM order_export_batches b JOIN order_export_versions v ON v.tenant_id = b.tenant_id AND v.batch_id = b.id
                               WHERE b.tenant_id = o.tenant_id AND b.livestream_id = o.livestream_id AND o.id = ANY(v.order_ids)))
        ORDER BY o.ended_at DESC, o.livestream_id, o.created_at DESC, o.id`,
      [livestreamId ?? null, [...LIVE_STATUSES, 'SUBMITTING']],
    );
  }

  async versionsNow(tx: Tx, livestreamId: string, orderId: string): Promise<{ ended: boolean; versions: number; open: boolean; approved: number; inTheMaking: boolean; beingSent: boolean }> {
    const r = await queryOne(
      tx,
      z.object({ ended: z.boolean(), versions: z.number().int(), open: z.boolean(), approved: z.number().int(), inTheMaking: z.boolean(), beingSent: z.boolean() }),
      `WITH current AS (
         SELECT v.tenant_id, v.id, v.status = ANY($3::text[]) AS open, v.status = 'SUBMITTING' AS sending,
                EXISTS (SELECT 1 FROM order_export_items e JOIN orders o ON o.tenant_id = e.tenant_id AND o.id = e.order_id
                         WHERE e.tenant_id = v.tenant_id AND e.version_id = v.id AND o.content_version <> e.order_version) AS outdated
           FROM order_export_batches b JOIN order_export_versions v ON v.tenant_id = b.tenant_id AND v.id = b.current_version_id
          WHERE b.livestream_id = $1
       ), approved AS (
         SELECT c.open AND NOT c.outdated AS open, c.sending, i.tenant_id, i.order_id, i.export_item_id
           FROM current c JOIN approval_decisions d ON d.tenant_id = c.tenant_id AND d.export_version_id = c.id
           JOIN approval_items i ON i.tenant_id = d.tenant_id AND i.decision_id = d.id
          WHERE (c.open OR c.sending) AND i.outcome = 'APPROVED'
       )
       SELECT l.status = 'ENDED' AS ended, (SELECT count(*) FROM current)::int AS versions, EXISTS (SELECT 1 FROM current WHERE open) AS open,
              (SELECT count(DISTINCT order_id) FROM approved WHERE open AND order_id NOT IN (${carrierLockedSql('ARRAY(SELECT order_id FROM approved WHERE open)')}))::int AS approved,
              ${inTheMakingSql('l.tenant_id', 'l.id')} AS "inTheMaking",
              EXISTS (SELECT 1 FROM approved a
                        JOIN order_export_items e ON e.tenant_id = a.tenant_id AND e.id = a.export_item_id
                        JOIN orders o ON o.tenant_id = e.tenant_id AND o.id = e.order_id AND o.content_version = e.order_version
                       WHERE a.sending AND a.order_id = $2
                         AND NOT EXISTS (SELECT 1 FROM carrier_batch_results r WHERE r.tenant_id = e.tenant_id AND r.export_item_id = e.id)) AS "beingSent"
         FROM livestreams l WHERE l.id = $1`,
      [livestreamId, orderId, LIVE_STATUSES],
    );
    if (!r) throw new Error('livestream not found for its versions');
    return r;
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

  async headerFacts(tx: Tx, livestreamId: string): Promise<Pick<ExportContext, 'shopName' | 'livestreamTitle' | 'livestreamStartedAt'>> {
    const r = await queryOne(
      tx,
      z.object({ shopName: z.string(), livestreamTitle: z.string(), livestreamStartedAt: z.date().nullable() }),
      'SELECT t.name AS "shopName", l.title AS "livestreamTitle", l.started_at AS "livestreamStartedAt" FROM livestreams l JOIN tenants t ON t.id = l.tenant_id WHERE l.id = $1',
      [livestreamId],
    );
    if (!r) throw new Error('livestream not found for export header');
    return r;
  }

  async carrierTemplates(tx: Tx): Promise<CarrierTemplate[]> {
    const rows = await queryMany(
      tx,
      templateRow,
      `SELECT DISTINCT ON (template_id) template_id AS "templateId", version, carrier_code AS "carrierCode", readiness, definition
         FROM carrier_templates ORDER BY template_id, version DESC`,
    );
    return rows.map((r) => {
      const d = definition.parse(r.definition);
      return { templateId: r.templateId, version: r.version, carrierCode: r.carrierCode, readiness: r.readiness, sheetName: d.sheetName, codMax: d.codMax, columns: d.columns };
    });
  }

  async insertFile(tx: Tx, f: Omit<ExportFileRow, 'id' | 'generatedAt'> & { tenantId: string }): Promise<string> {
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO export_files (tenant_id, version_id, kind, carrier_code, template_id, template_version, storage_key, sha256, byte_size, row_count, excluded_count)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [f.tenantId, f.versionId, f.kind, f.carrierCode, f.templateId, f.templateVersion, f.storageKey, f.sha256, f.byteSize, f.rowCount, f.excludedCount],
    );
    if (!r) throw new Error('file insert returned no id');
    return r.id;
  }

  filesOf(tx: Tx, versionId: string): Promise<ExportFileRow[]> {
    return queryMany(tx, fileRow, `${FILE_SELECT} WHERE version_id = $1 ORDER BY kind DESC, carrier_code NULLS FIRST`, [versionId]);
  }

  getFile(tx: Tx, id: string): Promise<ExportFileRow | undefined> {
    return queryOne(tx, fileRow, `${FILE_SELECT} WHERE id = $1`, [id]);
  }
}
