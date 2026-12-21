import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { RemittanceRepository, type OutstandingCod, type RemittanceLine, type RemittanceRun } from '../application/remittance-ports';

const runSchema: z.ZodType<RemittanceRun> = z.object({
  id: z.string(),
  carrierCode: z.string(),
  format: z.literal('GENERIC_CSV'),
  filename: z.string(),
  fileSha256: z.string(),
  lineCount: z.number().int(),
  matchedCount: z.number().int(),
  differenceCount: z.number().int(),
  reviewCount: z.number().int(),
  totalCollected: z.string(),
  totalFees: z.string(),
  totalNet: z.string(),
  uploadedBy: z.string(),
  createdAt: z.date(),
});
const lineSchema: z.ZodType<RemittanceLine> = z.object({
  id: z.string(),
  lineNo: z.number().int(),
  waybill: z.string(),
  shipmentId: z.string().nullable(),
  expectedCod: z.string().nullable(),
  collected: z.string().nullable(),
  fee: z.string().nullable(),
  difference: z.string().nullable(),
  outcome: z.enum(['MATCHED', 'SHORT', 'OVER', 'UNKNOWN_WAYBILL', 'NOT_DELIVERED', 'ALREADY_REMITTED', 'DUPLICATE_IN_FILE', 'INVALID_ROW', 'NOT_PRIMARY']),
  detail: z.string().nullable(),
});
const RUN = `SELECT id, carrier_code AS "carrierCode", format, filename, file_sha256 AS "fileSha256", line_count AS "lineCount", matched_count AS "matchedCount",
  difference_count AS "differenceCount", review_count AS "reviewCount", total_collected::text AS "totalCollected", total_fees::text AS "totalFees",
  total_net::text AS "totalNet", uploaded_by AS "uploadedBy", created_at AS "createdAt" FROM cod_remittance_runs`;

@Injectable()
export class PgRemittanceRepository extends RemittanceRepository {
  async fileSeen(tx: Tx, sha256: string): Promise<boolean> {
    return (await queryOne(tx, z.object({ ok: z.boolean() }), 'SELECT EXISTS (SELECT 1 FROM cod_remittance_runs WHERE file_sha256 = $1) AS ok', [sha256]))?.ok ?? false;
  }

  async alreadyRemitted(tx: Tx, shipmentId: string): Promise<boolean> {
    return (
      (await queryOne(tx, z.object({ ok: z.boolean() }), "SELECT EXISTS (SELECT 1 FROM cod_remittance_lines WHERE shipment_id = $1 AND outcome IN ('MATCHED', 'SHORT', 'OVER')) AS ok", [shipmentId]))?.ok ?? false
    );
  }

  async insert(tx: Tx, run: Omit<RemittanceRun, 'id' | 'createdAt' | 'format'> & { tenantId: string; storageKey: string; lines: Omit<RemittanceLine, 'id'>[] }): Promise<string> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO cod_remittance_runs (tenant_id, carrier_code, format, filename, file_sha256, storage_key, line_count, matched_count, difference_count, review_count,
                                        total_collected, total_fees, total_net, uploaded_by)
       VALUES ($1, $2, 'GENERIC_CSV', $3, $4, $5, $6, $7, $8, $9, $10::numeric, $11::numeric, $12::numeric, $13) RETURNING id`,
      [run.tenantId, run.carrierCode, run.filename, run.fileSha256, run.storageKey, run.lineCount, run.matchedCount, run.differenceCount, run.reviewCount, run.totalCollected, run.totalFees, run.totalNet, run.uploadedBy],
    );
    if (!r) throw new Error('remittance run insert returned no id');
    for (const l of [...run.lines].sort((a, b) => a.lineNo - b.lineNo)) {
      await execute(
        tx,
        `INSERT INTO cod_remittance_lines (tenant_id, run_id, line_no, waybill, shipment_id, expected_cod, collected, fee, difference, outcome, detail)
         VALUES ($1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10, $11)`,
        [run.tenantId, r.id, l.lineNo, l.waybill.slice(0, 60), l.shipmentId, l.expectedCod, l.collected, l.fee, l.difference, l.outcome, l.detail],
      );
    }
    return r.id;
  }

  async get(tx: Tx, id: string): Promise<(RemittanceRun & { lines: RemittanceLine[] }) | undefined> {
    const run = await queryOne(tx, runSchema, `${RUN} WHERE id = $1`, [id]);
    if (!run) return undefined;
    const lines = await queryMany(
      tx,
      lineSchema,
      `SELECT id, line_no AS "lineNo", waybill, shipment_id AS "shipmentId", expected_cod::text AS "expectedCod", collected::text AS collected, fee::text AS fee,
              difference::text AS difference, outcome, detail FROM cod_remittance_lines WHERE run_id = $1 ORDER BY line_no`,
      [id],
    );
    return { ...run, lines };
  }

  list(tx: Tx, limit: number): Promise<RemittanceRun[]> {
    return queryMany(tx, runSchema, `${RUN} ORDER BY created_at DESC, id LIMIT $1`, [limit]);
  }

  outstanding(tx: Tx, carrierCode: string | null, limit: number): Promise<OutstandingCod[]> {
    return queryMany(
      tx,
      z.object({ shipmentId: z.string(), waybill: z.string(), carrierCode: z.string(), codAmount: z.string(), deliveredAt: z.date().nullable() }),
      `SELECT s.id AS "shipmentId", s.waybill, s.carrier_code AS "carrierCode", s.cod_amount::text AS "codAmount", s.last_event_at AS "deliveredAt"
         FROM shipments s
        WHERE s.status = 'DELIVERED' AND s.cod_amount > 0 AND ($1::text IS NULL OR s.carrier_code = $1)
          AND ${notSecondaryShipment('s')} -- ADR-016 K-7: no COD is outstanding on a secondary waybill
          AND NOT EXISTS (SELECT 1 FROM cod_remittance_lines l WHERE l.tenant_id = s.tenant_id AND l.shipment_id = s.id AND l.outcome IN ('MATCHED', 'SHORT', 'OVER'))
        ORDER BY s.last_event_at NULLS LAST, s.id LIMIT $2`,
      [carrierCode, limit],
    );
  }
}
