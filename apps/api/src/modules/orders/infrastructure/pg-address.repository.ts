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
const exists = z.object({ ok: z.boolean() });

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

  async provinceExists(tx: Tx, version: string, code: string): Promise<boolean> {
    return (await queryOne(tx, exists, 'SELECT EXISTS (SELECT 1 FROM admin_provinces WHERE dataset_version = $1 AND code = $2) AS ok', [version, code]))?.ok ?? false;
  }

  async wardProvince(tx: Tx, version: string, wardCode: string): Promise<string | null> {
    const r = await queryOne(tx, z.object({ p: z.string() }), 'SELECT province_code AS p FROM admin_wards WHERE dataset_version = $1 AND code = $2', [version, wardCode]);
    return r?.p ?? null;
  }

  async carrierMapped(tx: Tx, carrierCode: string, version: string, wardCode: string): Promise<boolean> {
    return (
      (await queryOne(tx, exists, 'SELECT EXISTS (SELECT 1 FROM carrier_area_mappings WHERE carrier_code = $1 AND dataset_version = $2 AND ward_code = $3) AS ok', [carrierCode, version, wardCode]))?.ok ??
      false
    );
  }

  async unitNames(tx: Tx, version: string, provinceCode: string, wardCode: string): Promise<{ province: string | null; ward: string | null }> {
    const r = await queryOne(
      tx,
      z.object({ province: z.string().nullable(), ward: z.string().nullable() }),
      `SELECT (SELECT full_name FROM admin_provinces WHERE dataset_version = $1 AND code = $2) AS province,
              (SELECT full_name FROM admin_wards WHERE dataset_version = $1 AND code = $3) AS ward`,
      [version, provinceCode, wardCode],
    );
    return { province: r?.province ?? null, ward: r?.ward ?? null };
  }

  async insertLog(tx: Tx, l: Omit<ValidationLog, 'id' | 'validatedAt'> & { tenantId: string }): Promise<ValidationLog> {
    const r = await queryOne(
      tx,
      logRow,
      `INSERT INTO address_validation_logs (tenant_id, order_id, order_version, run_id, dataset_version, carrier_code, result, reasons)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING ${LOG_COLUMNS}`,
      [l.tenantId, l.orderId, l.orderVersion, l.runId, l.datasetVersion, l.carrierCode, l.result, l.reasons],
    );
    if (!r) throw new Error('validation log insert returned nothing');
    return r;
  }

  latestLog(tx: Tx, orderId: string): Promise<ValidationLog | undefined> {
    return queryOne(tx, logRow, `SELECT ${LOG_COLUMNS} FROM address_validation_logs WHERE order_id = $1 ORDER BY validated_at DESC, id DESC LIMIT 1`, [orderId]);
  }
}
