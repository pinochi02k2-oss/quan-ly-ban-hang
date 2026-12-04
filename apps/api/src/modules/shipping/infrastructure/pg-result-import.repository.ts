import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ResultImportRepository, type ResultImportRow, type ResultImportView } from '../application/result-import-ports';

const rowSchema: z.ZodType<ResultImportRow> = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  orderRef: z.string(),
  waybill: z.string(),
  codReported: z.string().nullable(),
  outcome: z.enum(['MATCHED', 'UNKNOWN_ORDER_REF', 'NOT_APPROVED', 'ALREADY_SUBMITTED', 'DUPLICATE_IN_FILE', 'WAYBILL_IN_USE', 'INVALID_ROW']),
  detail: z.string().nullable(),
  approvalItemId: z.string().nullable(),
  resultId: z.string().nullable(),
});
const headSchema = z.object({
  id: z.string(),
  versionId: z.string(),
  carrierCode: z.string(),
  format: z.literal('GENERIC_CSV'),
  filename: z.string(),
  fileSha256: z.string(),
  rowCount: z.number().int(),
  matchedCount: z.number().int(),
  reviewCount: z.number().int(),
  uploadedBy: z.string(),
  createdAt: z.date(),
});
const HEAD = `SELECT id, version_id AS "versionId", carrier_code AS "carrierCode", format, filename, file_sha256 AS "fileSha256", row_count AS "rowCount",
  matched_count AS "matchedCount", review_count AS "reviewCount", uploaded_by AS "uploadedBy", created_at AS "createdAt" FROM carrier_result_imports`;

@Injectable()
export class PgResultImportRepository extends ResultImportRepository {
  async fileSeen(tx: Tx, versionId: string, sha256: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), 'SELECT EXISTS (SELECT 1 FROM carrier_result_imports WHERE version_id = $1 AND file_sha256 = $2) AS ok', [versionId, sha256]))?.ok ?? false;
  }

  async insert(
    tx: Tx,
    p: { tenantId: string; versionId: string; carrierCode: string; filename: string; fileSha256: string; storageKey: string; uploadedBy: string; rows: Omit<ResultImportRow, 'id'>[] },
  ): Promise<string> {
    const matched = p.rows.filter((r) => r.outcome === 'MATCHED').length;
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO carrier_result_imports (tenant_id, version_id, carrier_code, format, filename, file_sha256, storage_key, row_count, matched_count, review_count, uploaded_by)
       VALUES ($1, $2, $3, 'GENERIC_CSV', $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [p.tenantId, p.versionId, p.carrierCode, p.filename, p.fileSha256, p.storageKey, p.rows.length, matched, p.rows.length - matched, p.uploadedBy],
    );
    if (!r) throw new Error('import insert returned no id');
    for (const row of [...p.rows].sort((a, b) => a.lineNo - b.lineNo)) {
      await execute(
        tx,
        `INSERT INTO carrier_result_import_rows (tenant_id, import_id, line_no, order_ref, waybill, cod_reported, outcome, detail, approval_item_id, result_id)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10)`,
        [p.tenantId, r.id, row.lineNo, row.orderRef.slice(0, 60), row.waybill.slice(0, 60), row.codReported, row.outcome, row.detail, row.approvalItemId, row.resultId],
      );
    }
    return r.id;
  }

  async get(tx: Tx, id: string): Promise<ResultImportView | undefined> {
    const h = await queryOne(tx, headSchema, `${HEAD} WHERE id = $1`, [id]);
    return h ? { ...h, rows: await this.rows(tx, id) } : undefined;
  }

  async ofVersion(tx: Tx, versionId: string): Promise<ResultImportView[]> {
    const heads = await queryMany(tx, headSchema, `${HEAD} WHERE version_id = $1 ORDER BY created_at, id`, [versionId]);
    const out: ResultImportView[] = [];
    for (const h of heads) out.push({ ...h, rows: await this.rows(tx, h.id) });
    return out;
  }

  private rows(tx: Tx, importId: string): Promise<ResultImportRow[]> {
    return queryMany(
      tx,
      rowSchema,
      `SELECT id, line_no AS "lineNo", order_ref AS "orderRef", waybill, cod_reported::text AS "codReported", outcome, detail, approval_item_id AS "approvalItemId", result_id AS "resultId"
         FROM carrier_result_import_rows WHERE import_id = $1 ORDER BY line_no`,
      [importId],
    );
  }
}
