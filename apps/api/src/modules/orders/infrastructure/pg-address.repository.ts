import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { AddressRepository, type DatasetInfo, type ValidationLog } from '../application/address-validation';

const datasetRow: z.ZodType<DatasetInfo> = z.object({
  version: z.string(),
  readiness: z.enum(['NOT_VERIFIED', 'VERIFIED']),
  provinceCount: z.number().int(),
  wardCount: z.number().int(),
});
const unitRow = z.object({ code: z.string(), fullName: z.string() });
const logRow: z.ZodType<ValidationLog> = z.object({
  id: z.string(),
  orderId: z.string(),
  orderVersion: z.number().int(),
  runId: z.string().nullable(),
  datasetVersion: z.string().nullable(),
  carrierCode: z.string().nullable(),
  result: z.enum(['VALID', 'NEEDS_REVIEW', 'INVALID']),
  reasons: z.array(
    z.enum(['ADDRESS_MISSING', 'PROVINCE_UNKNOWN', 'WARD_UNKNOWN', 'WARD_NOT_IN_PROVINCE', 'DATASET_UNAVAILABLE', 'LEGACY_DISTRICT_CODE', 'ADDRESS_LINE_TOO_SHORT', 'CARRIER_MAPPING_MISSING']),
  ),
  validatedAt: z.date(),
});
const LOG_COLUMNS = `id, order_id AS "orderId", order_version AS "orderVersion", run_id AS "runId", dataset_version AS "datasetVersion",
  carrier_code AS "carrierCode", result, reasons, validated_at AS "validatedAt"`;

@Injectable()
export class PgAddressRepository extends AddressRepository {
  activeDataset(tx: Tx): Promise<DatasetInfo | undefined> {
    return queryOne(tx, datasetRow, 'SELECT version, readiness, province_count AS "provinceCount", ward_count AS "wardCount" FROM admin_unit_datasets WHERE is_active');
  }

  provinces(tx: Tx, version: string): Promise<{ code: string; fullName: string }[]> {
    return queryMany(tx, unitRow, 'SELECT code, full_name AS "fullName" FROM admin_provinces WHERE dataset_version = $1 ORDER BY code', [version]);
  }

  wards(tx: Tx, version: string, provinceCode: string): Promise<{ code: string; fullName: string }[]> {
    return queryMany(tx, unitRow, 'SELECT code, full_name AS "fullName" FROM admin_wards WHERE dataset_version = $1 AND province_code = $2 ORDER BY code', [version, provinceCode]);
  }

  async provinceNames(tx: Tx, version: string, codes: string[]): Promise<Map<string, string>> {
    const rows = await queryMany(tx, unitRow, 'SELECT code, full_name AS "fullName" FROM admin_provinces WHERE dataset_version = $1 AND code = ANY($2::text[])', [version, codes]);
    return new Map(rows.map((r) => [r.code, r.fullName]));
  }

  async wardsByCode(tx: Tx, version: string, codes: string[]): Promise<Map<string, { provinceCode: string; fullName: string }>> {
    const rows = await queryMany(
      tx,
      z.object({ code: z.string(), provinceCode: z.string(), fullName: z.string() }),
      'SELECT code, province_code AS "provinceCode", full_name AS "fullName" FROM admin_wards WHERE dataset_version = $1 AND code = ANY($2::text[])',
      [version, codes],
    );
    return new Map(rows.map(({ code, ...ward }) => [code, ward]));
  }

  async carrierWards(tx: Tx, carrierCode: string, version: string, wardCodes: string[]): Promise<Set<string>> {
    const rows = await queryMany(
      tx,
      z.object({ code: z.string() }),
      'SELECT ward_code AS code FROM carrier_area_mappings WHERE carrier_code = $1 AND dataset_version = $2 AND ward_code = ANY($3::text[])',
      [carrierCode, version, wardCodes],
    );
    return new Set(rows.map((r) => r.code));
  }

  insertLogs(tx: Tx, tenantId: string, logs: readonly Omit<ValidationLog, 'id' | 'validatedAt'>[]): Promise<ValidationLog[]> {
    return queryMany(
      tx,
      logRow,
      `INSERT INTO address_validation_logs (tenant_id, order_id, order_version, run_id, dataset_version, carrier_code, result, reasons)
       SELECT $1, l."orderId", l."orderVersion", l."runId", l."datasetVersion", l."carrierCode", l.result, l.reasons
         FROM jsonb_to_recordset($2::jsonb) AS l("orderId" uuid, "orderVersion" int, "runId" uuid, "datasetVersion" text, "carrierCode" text, result text, reasons text[])
       RETURNING ${LOG_COLUMNS}`,
      [tenantId, JSON.stringify(logs)],
    );
  }

  latestLog(tx: Tx, orderId: string): Promise<ValidationLog | undefined> {
    return queryOne(tx, logRow, `SELECT ${LOG_COLUMNS} FROM address_validation_logs WHERE order_id = $1 ORDER BY validated_at DESC, id DESC LIMIT 1`, [orderId]);
  }
}
