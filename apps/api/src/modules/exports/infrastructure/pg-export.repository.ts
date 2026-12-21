import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ExportRepository, LIVE_STATUSES, type BatchRow, type BatchSummary, type ExportFileRow, type StoredItem, type VersionEventRow, type VersionRow, type VersionStatus } from '../application/ports';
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

  async setSubmissionChannel(tx: Tx, versionId: string, channel: 'API' | 'FILE_B'): Promise<void> {
    await execute(tx, 'UPDATE order_export_versions SET submission_channel = $2 WHERE id = $1 AND submission_channel IS NULL', [versionId, channel]);
  }

  async versionHasResultsOfSource(tx: Tx, versionId: string, source: 'API' | 'MANUAL_IMPORT'): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), 'SELECT EXISTS (SELECT 1 FROM carrier_batch_results WHERE version_id = $1 AND source = $2) AS ok', [versionId, source]))?.ok ?? false;
  }

  async lockFreshnessInputs(tx: Tx, orderIds: readonly string[]): Promise<void> {
    // ACTIVE and PROPOSED: an activation updates both (the proposal and the row it supersedes), so it waits for the
    // start, also the first activation of a key that has no active row yet. A proposal created and activated entirely
    // after this lock is not covered (recorded residual, Task Record 11.B.6b).
    await execute(tx, "SELECT 1 FROM automation_policies WHERE status IN ('ACTIVE', 'PROPOSED') AND key IN ('shipping_fee', 'payment_rules') ORDER BY id FOR SHARE");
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

  async orderCarrierLocked(tx: Tx, orderId: string, exceptVersionId: string | null): Promise<boolean> {
    return (
      (
        await queryOne(
          tx,
          z.object({ locked: z.boolean() }),
          `SELECT EXISTS (SELECT 1 FROM carrier_batch_results WHERE order_id = $1 AND status <> 'FAILED_FINAL' AND ($2::uuid IS NULL OR version_id <> $2))
               OR EXISTS (SELECT 1 FROM late_waybill_adoptions WHERE order_id = $1) AS locked`,
          [orderId, exceptVersionId],
        )
      )?.locked ?? false
    );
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
